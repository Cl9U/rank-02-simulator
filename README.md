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
- Active exam state, draft code, and history are saved in `data/progress.json`, which is created automatically. If that file is unreadable, it is renamed to `progress.json.corrupt-<time>` and the app starts fresh.

## Interface

The page fills the whole browser window and is laid out like VS Code:

- **Activity bar** on the left switches between Exam, Practice, and History.
- **Sidebar** shows level progress in an exam, a filterable exercise tree in practice (with pass and fail icons), a submission summary in history, and the open exercise's files. Toggle it with Ctrl+B.
- **Subject pane** and **editor** sit side by side. Drag the dividers to resize the sidebar, the subject, and the bottom panel; double-click a divider to reset it. Sizes are remembered in the browser.
- **Editor** is Monaco 0.52.2, served locally from `static/vendor/monaco/`, with the Dracula theme across the editor and the interface, a minimap, bracket pair colors, sticky scroll, and a ruler at column 80. Autocomplete suggests C keywords, identifiers in the current file, and the exercise's allowed functions.
- **Bottom panel** has three tabs. Toggle it with Ctrl+J.
  - **Output** shows grading results. When output is wrong, expected and actual output appear side by side, with differing lines and characters highlighted.
  - **Problems** lists compiler errors and warnings. The server checks your files about a second after you stop typing, without running any tests or recording history, and underlines problems in the editor. Click one to jump to it.
  - **Terminal** compiles and runs your code with arguments you type, like a shell. Quotes group words, `$'\t'` and `$'\n'` insert tabs and newlines, and ↑/↓ recall earlier arguments. Ctrl+Shift+Enter runs from the editor. Function exercises get an extra `test.c` tab for your own `main()`. It starts with the subject's prototype, is saved in the browser, and is never submitted or graded.
  - The **cat -e** switch shows invisible characters in Output and Terminal: `$` at line ends and `^I` for tabs.
- **Status bar** shows the mode, exercise, problem count, and cursor position. It turns red in the last 10 minutes of an exam.

Shortcuts: Ctrl+Enter submits, Ctrl+Shift+Enter runs in the terminal, Ctrl+S saves the draft, and the focus button hides everything except the editor and panel. Use ⌘ in place of Ctrl on Mac.

## Grading

GCC uses `-std=c11 -Wall -Wextra -Werror`. Function exercises link with a separate generated C harness. Program exercises run with argument lists and exact stdout comparisons. Every run has a two-second timeout, and each submission uses a temporary directory that is removed after grading. When installed, Valgrind checks the exercises marked for allocation. Grading reports the first failure, compiler diagnostics, crashes, or memory errors.

Before running tests, the grader uses `nm` to compare the submission's external symbols against the subject's allowed-function list. It reports forbidden references and allows helper functions defined in the submission. Local grading runs C code with the server user's permissions. Run your own code on localhost.

## Tests

```sh
python -m unittest
```

The tests cover the API, exam flow, corrupt progress recovery, the live check and terminal runs, and the grader (pass, wrong output, compile errors, forbidden functions, timeouts, crashes, and Valgrind). Grader tests are skipped when gcc or nm is missing.

## Project structure

```text
Exam/
├── app.py               Flask routes, exam progression, and JSON state
├── exercises.json       Editable exercise catalog
├── grading/
│   ├── cases.py         Private function and program fixtures
│   ├── limits.py        Child process resource limits
│   └── runner.py        GCC, live checks, terminal runs, test execution, and Valgrind
├── static/
│   ├── index.html       Workbench layout
│   ├── style.css        VS Code-style layout, Dracula colors
│   └── app.js           Editor, routing, and grading output
├── tests/               unittest suite for the app and grader
├── requirements.txt
└── SUBJECTS-LICENSE
```

## Add an exercise

1. Add an object to `exercises.json` with a unique `id`, an integer `level`, a `name`, the displayed `expected` and `allowed` fields, editable `files`, and a `description` with an example. Set `malloc: true` to run Valgrind when available. Add provided headers with the optional `support` object mapping filenames to contents.
2. Register tests in `grading/cases.py` under the same ID. For a program, use `program("my_exercise", [((...), "expected stdout\\n"), ...])`, giving each invocation's argument tuple and exact stdout. For a function, use `function("my_exercise", "int my_exercise(int);", [("input label", "printf(\"%d\", my_exercise(2));", "4"), ...])`. Each function snippet runs in its own process and writes the observed value to stdout. Put any required declarations and includes alongside the prototype.
3. Restart Flask, select the exercise in Practice, and try both a passing and a failing submission. Finish any active exam before removing or renaming its exercises.
