# Exam Rank 02

A local Flask simulator for the 42 C exam. The pool includes 57 exercises across levels 1–4.

## Setup

On Debian or Ubuntu, install Python, GCC, and binutils. Valgrind is optional.

```sh
sudo apt install python3 python3-venv gcc binutils
sudo apt install valgrind
```

From the project directory, create a virtual environment and start the server.

```sh
cd Exam
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python app.py
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000). Use `python app.py --port 8000` if port 5000 is already in use. Stop the server with Ctrl+C. Linux and WSL provide the expected GCC and subprocess environment.

## Exam and practice

- **Exam** starts at 180 minutes by default. Pick a duration before starting. The server randomly picks one exercise per level and unlocks the next after a pass. Each level goes through its entire pool before starting a new cycle. A pick counts when an exam starts, even if you never reach that level. Cycles are saved across restarts. Practice has no effect on them.
- **Practice** opens any exercise with no submission deadline. A running exam continues counting down while you practice, browse history, or close the app.
- **Restart exam** clears the current exam's drafts and starts a fresh run at level 1 with the same duration. Exercise rotations and submission history carry forward.
- **History** records each graded submission. Time on exercise is cumulative from unlock or first opening in practice. A practice pass resets that exercise's time for subsequent attempts.
- Active exam state, draft code, and history are saved in `data/progress.json`, which is created automatically. The bundled Monaco editor supports native paste, per-file undo, and C syntax highlighting with a Dracula theme. Autocomplete suggests C keywords, identifiers in the current file, and functions allowed by the exercise. Use Ctrl+Space to open suggestions, or Ctrl/Cmd+S to save the draft immediately. Monaco version 0.52.2 is served locally from `static/vendor/monaco/`. Browser extensions may supply their own features.

## Grading

GCC uses `-std=c11 -Wall -Wextra -Werror`. Function exercises link with a separate generated C harness. Program exercises run with argument lists and exact stdout comparisons. Every run has a two-second timeout, and each submission uses a temporary directory that is removed after grading. When installed, Valgrind checks the exercises marked for allocation. Grading reports the first failure, compiler diagnostics, crashes, or memory errors.

Before running tests, the grader uses `nm` to compare the submission's external symbols against the subject's allowed-function list. It reports forbidden references and allows helper functions defined in the submission. Local grading runs C code with the server user's permissions. Run your own code on localhost.

## Project structure

```text
Exam/
├── app.py               Flask routes, exam progression, and JSON state
├── exercises.json       Editable exercise catalog
├── grading/
│   ├── cases.py         Private function and program fixtures
│   ├── limits.py        Child process resource limits
│   └── runner.py        GCC, test execution, and Valgrind
├── static/
│   ├── index.html
│   ├── style.css
│   └── app.js
├── requirements.txt
└── SUBJECTS-LICENSE
```

## Add an exercise

1. Add an object to `exercises.json` with a unique `id`, an integer `level`, a `name`, the displayed `expected` and `allowed` fields, editable `files`, and a `description` with an example. Set `malloc: true` to run Valgrind when available. Add provided headers with the optional `support` object mapping filenames to contents.
2. Register tests in `grading/cases.py` under the same ID. For a program, use `program("my_exercise", [((...), "expected stdout\\n"), ...])`, giving each invocation's argument tuple and exact stdout. For a function, use `function("my_exercise", "int my_exercise(int);", [("input label", "printf(\"%d\", my_exercise(2));", "4"), ...])`. Each function snippet runs in its own process and writes the observed value to stdout. Put any required declarations and includes alongside the prototype.
3. Restart Flask, select the exercise in Practice, and try both a passing and a failing submission. Finish any active exam before removing or renaming its exercises.

## Share a clean copy

Share the project files and skip `.venv/`, `__pycache__/`, and `data/`. The `data/` folder contains your drafts, exam progress, and submission history. Your friends can follow the setup steps to create their own local copies.

Subjects are adapted from Alex Higuera's MIT-licensed repository. The linked pool is supplemented with `inter`. [Exam_Rank_02_42_School](https://github.com/alexhiguera/Exam_Rank_02_42_School)
