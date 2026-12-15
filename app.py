"""Local Flask app for the Rank 02 exam simulator."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import random
import re
from tempfile import NamedTemporaryFile
import threading
import time
import uuid

from flask import Flask, abort, jsonify, request

from grading.cases import FUNCTIONS, PROGRAMS
from grading.runner import SCRATCH, check, execute, grade

ROOT = Path(__file__).resolve().parent
FILE_NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_]*\.[ch]")
DEFAULT_MINUTES = 180


def load_state(path):
    """Read saved progress, setting a corrupt file aside instead of failing to start."""
    empty = {"exam": None, "history": [], "drafts": {}}
    if not path.exists():
        return empty
    try:
        state = json.loads(path.read_text())
        if not isinstance(state, dict):
            raise ValueError("progress file must contain a JSON object")
    except (OSError, ValueError) as exc:
        backup = path.with_name(f"{path.name}.corrupt-{int(time.time())}")
        path.replace(backup)
        print(f"Warning: could not read {path} ({exc}). Moved it to {backup} and started fresh.")
        return empty
    for key, value in empty.items():
        state.setdefault(key, value)
    return state


def create_app(data_path=None):
    app = Flask(__name__, static_folder=ROOT / "static")
    app.config.update(MAX_CONTENT_LENGTH=512 * 1024, TRUSTED_HOSTS=["localhost", "127.0.0.1"])
    path = Path(data_path) if data_path else ROOT / "data" / "progress.json"
    pool = json.loads((ROOT / "exercises.json").read_text())
    exercises = {item["id"]: item for item in pool}
    levels = sorted({item["level"] for item in pool})
    public_fields = ("id", "name", "level", "expected", "allowed", "files", "description", "optional", "support")
    if not levels or len(exercises) != len(pool):
        raise ValueError("Exercise IDs must be unique and the pool must contain exercises.")
    for item in pool:
        filenames = item["files"] + list(item.get("support", {}))
        if (not any(f.endswith(".c") for f in item["files"])
                or len(set(filenames)) != len(filenames)
                or any(not FILE_NAME.fullmatch(f) for f in filenames)
                or item.get("fixture", item["id"]) not in FUNCTIONS.keys() | PROGRAMS.keys()):
            raise ValueError(f"Invalid files or missing fixture for {item['id']}")
    state = load_state(path)
    lock = threading.Lock()
    grading = threading.Lock()
    # Live checks and test runs share a small pool so a burst of edits cannot pile up compilers.
    tools = threading.BoundedSemaphore(2)

    def save():
        path.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as temp:
            temp_path = Path(temp.name)
            try:
                json.dump(state, temp)
                temp.flush()
                os.fsync(temp.fileno())
                os.replace(temp_path, path)
            finally:
                temp_path.unlink(missing_ok=True)

    def kind(item):
        return "function" if item.get("fixture", item["id"]) in FUNCTIONS else "program"

    def public(item):
        return {**{key: item[key] for key in public_fields if key in item}, "kind": kind(item)}

    def status(exam, now):
        if exam is None:
            return "ready"
        if exam["index"] == len(exam["picks"]):
            return "complete"
        if now >= exam["deadline"]:
            return "expired"
        return "active"

    def snapshot():
        exam = state["exam"]
        now = time.time()
        stage = status(exam, now)
        active_id = exam["picks"][exam["index"]] if stage == "active" else None
        duration = exam["duration"] if exam else DEFAULT_MINUTES
        remaining = duration * 60 if exam is None else max(0, exam["deadline"] - exam.get("finished", now))
        return {
            "status": stage, "duration": duration,
            "remaining": remaining,
            "exercise": public(exercises[active_id]) if active_id in exercises else None,
            "progress": exam["index"] if exam else 0, "total": len(exam["picks"]) if exam else len(levels),
            "exam_id": exam["id"] if exam else None,
        }

    def body():
        if not request.is_json:
            abort(415)
        payload = request.get_json()
        if not isinstance(payload, dict):
            abort(400)
        return payload

    def editor_context(payload):
        mode, exercise_id = payload.get("mode"), payload.get("exercise")
        if mode not in ("exam", "practice") or not isinstance(exercise_id, str):
            abort(400)
        exam = state["exam"]
        if mode == "exam":
            if (status(exam, time.time()) != "active" or payload.get("exam_id") != exam["id"]
                    or exercise_id != exam["picks"][exam["index"]]):
                abort(409, "This exam exercise is no longer active.")
        if exercise_id not in exercises:
            abort(404, "Exercise is missing from the pool.")
        key = f"{exam['id']}:{exercise_id}" if mode == "exam" else f"practice:{exercise_id}"
        return exercises[exercise_id], key

    def source_files(payload, item):
        source = payload.get("source")
        if (not isinstance(source, dict) or set(source) - set(item["files"])
                or any(not isinstance(value, str) or "\x00" in value for value in source.values())):
            abort(400, "Invalid source files.")
        return {filename: source.get(filename, "") for filename in item["files"]}

    def scratch_file(payload, item):
        scratch = payload.get("scratch")
        if scratch is None:
            return None
        if (kind(item) != "function" or SCRATCH in item["files"] + list(item.get("support", {}))
                or not isinstance(scratch, str) or "\x00" in scratch):
            abort(400, "Invalid test file.")
        return scratch

    def with_tools(task):
        if not tools.acquire(blocking=False):
            abort(409, "Another check or run is still in progress.")
        try:
            return task()
        except (OSError, RuntimeError) as exc:
            abort(503, str(exc))
        finally:
            tools.release()

    @app.errorhandler(400)
    @app.errorhandler(404)
    @app.errorhandler(409)
    @app.errorhandler(413)
    @app.errorhandler(415)
    @app.errorhandler(503)
    def error(exc):
        return jsonify(error=exc.description), exc.code

    @app.get("/")
    def index():
        return app.send_static_file("index.html")

    @app.get("/api/state")
    def get_state():
        with lock:
            return jsonify(snapshot())

    @app.get("/api/exercises")
    def get_exercises():
        return jsonify([public(item) for item in pool])

    @app.get("/api/history")
    def history():
        with lock:
            return jsonify(list(reversed(state["history"])))

    @app.post("/api/start", defaults={"restart": False})
    @app.post("/api/restart", defaults={"restart": True})
    def start(restart):
        payload = body()
        with lock:
            if grading.locked():
                abort(409, "Wait for the current submission to finish grading.")
            previous = state["exam"]
            if restart:
                if previous is None or payload.get("exam_id") != previous["id"]:
                    abort(409, "The exam has changed. Refresh before restarting.")
                minutes = previous["duration"]
            elif status(previous, time.time()) == "active":
                abort(409, "An exam is already active.")
            else:
                minutes = payload.get("minutes")
            if type(minutes) is not int or not 1 <= minutes <= 1440:
                abort(400, "Duration must be between 1 and 1440 minutes.")
            previous_picks = set(previous["picks"]) if previous else set()
            cycles = state.setdefault("exercise_cycles", {
                str(level): [item["id"] for item in pool
                             if item["level"] == level and item["id"] in previous_picks]
                for level in levels
            })
            picks = []
            for level in levels:
                choices = [item["id"] for item in pool if item["level"] == level]
                level_key = str(level)
                seen = set(cycles.get(level_key, ())).intersection(choices)
                remaining = [exercise_id for exercise_id in choices if exercise_id not in seen]
                if not remaining:
                    seen.clear()
                    remaining = [exercise_id for exercise_id in choices if exercise_id not in previous_picks] or choices
                pick = random.choice(remaining)
                picks.append(pick)
                cycles[level_key] = sorted(seen | {pick})
            now = time.time()
            state["drafts"] = {k: v for k, v in state["drafts"].items() if k.startswith("practice:")}
            state["exam"] = {"id": uuid.uuid4().hex, "index": 0, "picks": picks,
                             "duration": minutes, "deadline": now + minutes * 60, "opened": now}
            save()
            return jsonify(snapshot())

    @app.post("/api/editor")
    def editor():
        payload = body()
        with lock:
            _, key = editor_context(payload)
            draft = state["drafts"].setdefault(key, {"source": {}, "opened": time.time()})
            save()
            return jsonify(draft["source"])

    @app.post("/api/draft")
    def draft():
        payload = body()
        with lock:
            item, key = editor_context(payload)
            entry = state["drafts"].setdefault(key, {"source": {}, "opened": time.time()})
            entry["source"] = source_files(payload, item)
            save()
        return jsonify(ok=True)

    @app.post("/api/check")
    def check_source():
        payload = body()
        with lock:
            item, _ = editor_context(payload)
        source, scratch = source_files(payload, item), scratch_file(payload, item)
        return jsonify(with_tools(lambda: check(item, source, scratch)))

    @app.post("/api/run")
    def run_source():
        payload = body()
        with lock:
            item, _ = editor_context(payload)
        source, scratch = source_files(payload, item), scratch_file(payload, item)
        args = payload.get("args", [])
        if (not isinstance(args, list) or len(args) > 64
                or any(not isinstance(arg, str) or "\x00" in arg for arg in args)):
            abort(400, "Invalid arguments.")
        return jsonify(with_tools(lambda: execute(item, source, args, scratch)))

    @app.post("/api/submit")
    def submit():
        payload = body()
        if not grading.acquire(blocking=False):
            abort(409, "A submission is already grading.")
        try:
            with lock:
                item, key = editor_context(payload)
                source = source_files(payload, item)
                mode = payload["mode"]
                submitted = time.time()
                exam = state["exam"]
                entry = state["drafts"].setdefault(key, {"source": {}, "opened": submitted})
                entry["source"] = source
                elapsed = submitted - (exam["opened"] if mode == "exam" else entry["opened"])
                save()
            try:
                result = grade(item, source)
            except (OSError, RuntimeError) as exc:
                abort(503, str(exc))
            with lock:
                now = time.time()
                # A submission received before the deadline counts even if grading finishes later.
                if mode == "exam" and exam is state["exam"] and result["status"] == "PASS":
                    exam["index"] += 1
                    exam["opened"] = now
                    if exam["index"] == len(exam["picks"]):
                        exam["finished"] = now
                state["history"].append({
                    "at": datetime.fromtimestamp(submitted, timezone.utc).isoformat(),
                    "mode": mode, "exam_id": exam["id"] if mode == "exam" else None,
                    "exercise": item["name"], "exercise_id": item["id"], "level": item["level"],
                    "seconds": max(0, int(elapsed)), "status": result["status"],
                })
                if mode == "practice" and result["status"] == "PASS":
                    entry["opened"] = now
                save()
                return jsonify(result=result, exam=snapshot())
        finally:
            grading.release()

    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=5000)
    args = parser.parse_args()
    create_app().run(host="127.0.0.1", port=args.port)
