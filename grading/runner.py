"""Compile each submission and grade it against server-side fixtures."""
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory

from .cases import PROGRAMS, FUNCTIONS


# Address-space cap for the submission itself. gcc and Valgrind run without it:
# Valgrind reserves far more virtual memory than the program under test uses.
SUBMISSION_MEMORY = 512 * 2**20
FLAGS = ["-std=c11", "-Wall", "-Wextra", "-Werror"]
# Ungraded file where the student writes a main() to try out a function exercise.
SCRATCH = "test.c"
RUN_TIMEOUT = 5
OUTPUT_LIMIT = 131072


def run(command, directory, timeout, memory=None):
    limits = [sys.executable, "-I", str(Path(__file__).with_name("limits.py"))]
    if memory:
        limits += ["--memory", str(memory)]
    with open(directory / "stdout", "w+b") as out, open(directory / "stderr", "w+b") as err:
        with subprocess.Popen(
            [*limits, *command],
            cwd=directory, stdin=subprocess.DEVNULL, stdout=out, stderr=err,
            start_new_session=True, env={"PATH": os.defpath, "LC_ALL": "C"},
        ) as process:
            try:
                status = process.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                status = None
            finally:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            out.seek(0)
            err.seek(0)
            return status, out.read(OUTPUT_LIMIT), err.read(8192)


def failure(detail, **fields):
    return {"status": "FAIL", "detail": detail, **fields}


def compile_failure(status, stderr):
    if status is None:
        return failure("Compilation timed out")
    return failure("Compilation error", diagnostics=stderr.decode(errors="replace"))


def output_excerpt(output, position):
    start = max(0, position - 80)
    end = position + 120
    return ("…" if start else "") + output[start:end].decode(errors="backslashreplace") + (
        "…" if end < len(output) else ""
    )


def write_files(directory, exercise, source, scratch=None):
    """Write support headers, the student's files, and the optional scratch file. Return the .c inputs."""
    files = exercise["files"]
    if isinstance(source, str):
        source = {files[0]: source}
    extra = {SCRATCH: scratch} if scratch is not None else {}
    for filename, code in (exercise.get("support", {}) | source | extra).items():
        (directory / filename).write_text(code)
    return [filename for filename in files if filename.endswith(".c")] + list(extra)


def require_compiler():
    compiler = shutil.which("gcc")
    if not compiler:
        raise RuntimeError("gcc is required")
    return compiler


def check(exercise, source, scratch=None):
    """Compile without linking or running anything, for live diagnostics in the editor."""
    compiler = require_compiler()
    with TemporaryDirectory(prefix="rank02-check-") as folder:
        directory = Path(folder)
        output = []
        for filename in write_files(directory, exercise, source, scratch):
            status, _, stderr = run([compiler, *FLAGS, "-fsyntax-only", filename], directory, 10)
            output.append(f"{filename}: check timed out\n" if status is None else stderr.decode(errors="replace"))
        return {"diagnostics": "".join(output)}


def execute(exercise, source, args, scratch=None):
    """Build the student's files (plus the scratch file) and run them with their own arguments."""
    compiler = require_compiler()
    with TemporaryDirectory(prefix="rank02-run-") as folder:
        directory = Path(folder)
        inputs = write_files(directory, exercise, source, scratch)
        status, _, stderr = run([compiler, *FLAGS, *inputs, "-o", "a.out"], directory, 15)
        if status != 0:
            return {"stage": "compile", "ok": False, "status": "Compilation failed",
                    "diagnostics": "Compilation timed out" if status is None else stderr.decode(errors="replace")}
        status, output, errors = run(["./a.out", *args], directory, RUN_TIMEOUT, SUBMISSION_MEMORY)
        if status is None:
            summary = f"Timed out ({RUN_TIMEOUT} seconds)"
        elif status < 0:
            summary = f"Crashed ({signal.Signals(-status).name})"
        else:
            summary = f"Exited with status {status}"
        return {"stage": "run", "ok": status == 0, "status": summary,
                "stdout": output.decode(errors="backslashreplace"),
                "stderr": errors.decode(errors="backslashreplace"),
                "truncated": len(output) == OUTPUT_LIMIT}


def grade(exercise, source):
    name = exercise["id"]
    fixture = exercise.get("fixture", name)
    compiler = shutil.which("gcc")
    symbol_tool = shutil.which("nm")
    if not compiler or not symbol_tool:
        raise RuntimeError("gcc and nm (binutils) are required")
    with TemporaryDirectory(prefix="rank02-") as folder:
        directory = Path(folder)
        inputs = write_files(directory, exercise, source)
        if fixture in FUNCTIONS:
            preamble, cases = FUNCTIONS[fixture]
            branches = "\n".join(
                f"case {index}: {{ {body} break; }}"
                for index, (_, body, _) in enumerate(cases)
            )
            (directory / "_grader.c").write_text(
                '#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n'
                '#include <limits.h>\n#include <stddef.h>\n'
                + preamble + '\nint main(int argc, char **argv) {\n'
                'if (argc != 2) return 2;\nswitch (atoi(argv[1])) {\n'
                + branches + '\ndefault: return 2;\n}\nreturn 0;\n}\n'
            )
            checks = [([str(i)], label, expected) for i, (label, _, expected) in enumerate(cases)]
        else:
            checks = [(args, json.dumps(args), expected) for args, expected in PROGRAMS[fixture]]

        flags = [compiler, *FLAGS]
        objects = []
        for filename in inputs:
            obj = Path(filename).with_suffix(".o").name
            status, _, stderr = run([*flags, "-fno-builtin", "-c", filename, "-o", obj], directory, 10)
            if status != 0:
                return compile_failure(status, stderr)
            objects.append(obj)

        # Resolve calls between submitted files before checking external symbols.
        checked_object = objects[0]
        if len(objects) > 1:
            checked_object = "_submission.o"
            status, _, stderr = run([compiler, "-r", *objects, "-o", checked_object], directory, 10)
            if status != 0:
                return compile_failure(status, stderr)
        status, undefined, _ = run(
            [symbol_tool, "--format=posix", "--undefined-only", checked_object], directory, 10,
        )
        if status != 0 or len(undefined) == OUTPUT_LIMIT:
            raise RuntimeError("Could not check the submission's external functions")
        allowed = {name.strip() for name in exercise["allowed"].split(",") if name.strip() != "None"}
        compiler_symbols = {"_GLOBAL_OFFSET_TABLE_", "__stack_chk_fail", "__stack_chk_fail_local"}
        external = {line.split()[0] for line in undefined.decode().splitlines() if line.strip()}
        forbidden = sorted(external - allowed - compiler_symbols)
        if forbidden:
            return failure("Forbidden function or external symbol", diagnostics=", ".join(forbidden))

        if fixture in FUNCTIONS:
            # Compile the harness separately so diagnostics cannot reveal its source.
            status, _, _ = run([*flags, "-c", "_grader.c"], directory, 10)
            if status != 0:
                return failure("Compilation error", diagnostics="Check the required header and declarations.")
            objects.append("_grader.o")
        status, _, stderr = run([*flags, *objects, "-o", "submission"], directory, 10)
        if status != 0:
            return compile_failure(status, stderr)

        valgrind = shutil.which("valgrind") if exercise.get("malloc") else None
        for args, label, expected in checks:
            if len(label) > 1000:
                label = label[:800] + "…" + label[-199:]
            expected_bytes = expected.encode()
            status, output, _ = run(["./submission", *args], directory, 2, SUBMISSION_MEMORY)
            if status is None:
                got = "Timed out (2 seconds)"
            elif status < 0:
                got = f"Crashed ({signal.Signals(-status).name})"
            elif status:
                got = f"Exited with status {status}"
            elif output != expected_bytes:
                if max(len(output), len(expected_bytes)) <= 2000:
                    return failure("Test failed", input=label, expected=expected,
                                   got=output.decode(errors="backslashreplace"))
                mismatch = next(
                    (i for i, (a, b) in enumerate(zip(expected_bytes, output)) if a != b),
                    min(len(expected_bytes), len(output)),
                )
                return failure(f"Output differs at byte {mismatch + 1}", input=label,
                               expected=output_excerpt(expected_bytes, mismatch),
                               got=output_excerpt(output, mismatch))
            else:
                if valgrind:
                    vg_status, _, vg_error = run([
                        valgrind, "--quiet", "--leak-check=full",
                        "--show-leak-kinds=definite,indirect,possible",
                        "--errors-for-leak-kinds=definite,indirect,possible",
                        "--error-exitcode=97", "./submission", *args,
                    ], directory, 2)
                    if vg_status == 97:
                        return failure("Valgrind reported memory errors or leaks", input=label,
                                       diagnostics=vg_error.decode(errors="replace"))
                    if vg_status != 0:
                        return failure("Valgrind check timed out" if vg_status is None else
                                       "Valgrind check failed to run", input=label)
                continue
            # The program did not finish normally, so there is no output to compare.
            return failure(got, input=label, expected=expected[:2000])
        return {"status": "PASS"}
