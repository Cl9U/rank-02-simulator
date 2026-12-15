"use strict";

const $ = id => document.getElementById(id);
const SECTIONS = ["welcome", "workspace", "history"];
const SIDE_SECTIONS = ["exam-side", "practice", "history-side", "explorer"];
const MODES = {exam: ["mortar-board", "Exam"], practice: ["beaker", "Practice"], history: ["history", "History"]};
const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem("rank02." + key)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem("rank02." + key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  },
};

let editor;
let editorReady;
const models = new Map();
const viewStates = new Map();
const dirty = new Set();
const durationInput = $("minutes");
let exam, pool, mode, exercise, context, file, source;
let practiceId = store.get("practice", null);
let clockEnd = 0;
let result;
let routeVersion = 0;
let draftTimer;
let requests = Promise.resolve();
let submitting = false;
let restarting = false;
const SCRATCH = "test.c";
let problems = [];
let catE = store.get("catE", true);
let running = false;
let terminalEntries = [];
let terminalFor;
const runHistory = [];
let historyIndex = 0;

function icon(name) {
  const span = document.createElement("span");
  span.className = `ci ci-${name}`;
  span.setAttribute("aria-hidden", "true");
  return span;
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

async function api(path, payload) {
  const response = await fetch("/api/" + path, payload === undefined ? {} : {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(payload),
  });
  if (path === "restart" && response.status === 404) {
    throw Error("Stop and relaunch the Flask server to load the restart feature, then refresh this page.");
  }
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Request failed.");
  return data;
}

function message(text = "") {
  $("message").textContent = text;
  $("message").hidden = !text;
}

function duration(total) {
  const seconds = Math.max(0, Math.ceil(total));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(number => String(number).padStart(2, "0")).join(":");
}

function syncExam(state) {
  exam = state;
  clockEnd = performance.now() + state.remaining * 1000;
  tick();
}

function tick() {
  if (!exam) return;
  const active = exam.status === "active";
  let remaining = mode === "exam" && exam.status === "ready"
    ? (Number(durationInput.value) || exam.duration) * 60 : exam.remaining;
  if (active) remaining = Math.max(0, (clockEnd - performance.now()) / 1000);
  $("clock-label").textContent = mode !== "exam" && active ? "Exam running" : "Exam time";
  $("clock").textContent = duration(remaining);
  const low = active && remaining < 600;
  $("statusbar").classList.toggle("low", low);
  document.querySelector(".clock").classList.toggle("low", low);
  if (active && remaining <= 0 && !submitting) {
    exam.status = "expired";
    exam.remaining = 0;
    if (mode === "exam") route();
  }
}

/* ---------- Layout: sidebar, panel, focus mode and resizable sashes ---------- */

const rootStyle = document.documentElement.style;
const SIZES = {sidebar: "--sidebar-w", subject: "--subject-w", panel: "--panel-h"};
for (const [key, property] of Object.entries(SIZES)) {
  const value = store.get(key, null);
  if (value) rootStyle.setProperty(property, value);
}
document.body.classList.toggle("no-sidebar", store.get("sidebarHidden", false));
document.body.classList.toggle("no-panel", store.get("panelHidden", false));
$("toggle-sidebar").setAttribute("aria-pressed", String(!store.get("sidebarHidden", false)));

const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

for (const sash of document.querySelectorAll(".sash")) {
  const kind = sash.dataset.resize;
  sash.addEventListener("dblclick", () => {
    rootStyle.removeProperty(SIZES[kind]);
    store.set(kind, null);
  });
  sash.addEventListener("pointerdown", event => {
    event.preventDefault();
    sash.setPointerCapture(event.pointerId);
    sash.classList.add("active");
    const move = moved => {
      let value;
      if (kind === "sidebar") {
        const left = $("activity").getBoundingClientRect().right;
        value = clamp(moved.clientX - left, 170, window.innerWidth * 0.5) + "px";
      } else if (kind === "subject") {
        const box = $("split").getBoundingClientRect();
        value = clamp((moved.clientX - box.left) / box.width * 100, 15, 75).toFixed(2) + "%";
      } else {
        const box = $("workspace").getBoundingClientRect();
        value = clamp(box.bottom - moved.clientY, 80, Math.max(80, box.height - 120)) + "px";
      }
      rootStyle.setProperty(SIZES[kind], value);
      store.set(kind, value);
    };
    const up = () => {
      sash.classList.remove("active");
      sash.removeEventListener("pointermove", move);
      sash.removeEventListener("pointerup", up);
      sash.removeEventListener("pointercancel", up);
    };
    sash.addEventListener("pointermove", move);
    sash.addEventListener("pointerup", up);
    sash.addEventListener("pointercancel", up);
  });
}

function toggleSidebar() {
  if (matchMedia("(max-width: 800px)").matches) {
    document.body.classList.toggle("show-sidebar-mobile");
    return;
  }
  const hidden = document.body.classList.toggle("no-sidebar");
  store.set("sidebarHidden", hidden);
  $("toggle-sidebar").setAttribute("aria-pressed", String(!hidden));
}

function setPanel(visible) {
  document.body.classList.toggle("no-panel", !visible);
  store.set("panelHidden", !visible);
}

function setEditorFocusMode(enabled) {
  document.body.classList.toggle("editor-focused", enabled);
  const button = $("focus-editor");
  button.setAttribute("aria-pressed", String(enabled));
  button.title = enabled ? "Exit focus mode" : "Focus editor";
  button.replaceChildren(icon(enabled ? "screen-normal" : "screen-full"),
    el("span", {className: "sr", textContent: button.title}));
}

/* ---------- Grading output and compiler problems ---------- */

function parseProblems(text) {
  const problems = [];
  const pattern = /^([\w.]+):(\d+):(\d+): (fatal error|error|warning|note): (.*)$/gm;
  for (const [, name, line, column, severity, detail] of (text || "").matchAll(pattern)) {
    problems.push({file: name, line: Number(line), column: Number(column),
      severity: severity === "fatal error" ? "error" : severity, text: detail});
  }
  return problems;
}

function applyMarkers(problems) {
  if (!window.monaco) return;
  const severity = {error: monaco.MarkerSeverity.Error, warning: monaco.MarkerSeverity.Warning,
    note: monaco.MarkerSeverity.Info};
  for (const [name, model] of models) {
    monaco.editor.setModelMarkers(model, "gcc", problems.filter(problem => problem.file === name).map(problem => {
      const line = clamp(problem.line, 1, model.getLineCount());
      const column = clamp(problem.column, 1, model.getLineMaxColumn(line));
      const word = model.getWordAtPosition({lineNumber: line, column});
      return {severity: severity[problem.severity], message: problem.text, source: "gcc",
        startLineNumber: line, startColumn: word?.startColumn ?? column,
        endLineNumber: line, endColumn: word?.endColumn ?? column + 1};
    }));
  }
}

function revealProblem(problem) {
  if (!models.has(problem.file)) return;
  selectFile(problem.file);
  const position = {lineNumber: problem.line, column: problem.column};
  editor.setPosition(position);
  editor.revealPositionInCenter(position);
  editor.focus();
}

function problemRow(problem) {
  const row = el("button", {type: "button", className: "problem"},
    icon(problem.severity === "note" ? "info" : problem.severity),
    el("span", {textContent: problem.text}),
    el("span", {className: "where", textContent: `${problem.file} [Ln ${problem.line}, Col ${problem.column}]`}));
  row.addEventListener("click", () => revealProblem(problem));
  return row;
}

function setProblems(list) {
  problems = list;
  applyMarkers(list);
  $("status-errors").textContent = list.filter(problem => problem.severity === "error").length;
  $("status-warnings").textContent = list.filter(problem => problem.severity === "warning").length;
  $("problem-count").textContent = list.length;
  $("problem-count").hidden = !list.length;
  $("problems").replaceChildren(...(list.length ? list.map(problemRow)
    : [el("p", {className: "placeholder", textContent: "No problems have been detected in your files."})]));
}

function showPane(name) {
  for (const tab of document.querySelectorAll(".panel-tab")) {
    tab.setAttribute("aria-selected", String(tab.dataset.pane === name));
  }
  for (const pane of document.querySelectorAll("#panel .pane")) pane.hidden = pane.dataset.pane !== name;
  setPanel(true);
}

/** Render text the way `cat -e` shows it: $ before each newline, ^I for tabs, ^X for other controls. */
function visible(text) {
  const fragment = document.createDocumentFragment();
  if (!catE) {
    fragment.append(text);
    return fragment;
  }
  let plain = "";
  const marker = value => {
    if (plain) fragment.append(plain);
    plain = "";
    fragment.append(el("span", {className: "invisible", textContent: value}));
  };
  for (const char of text) {
    const code = char.codePointAt(0);
    if (char === "\n") {
      marker("$");
      plain = "\n";
    } else if (code < 32 || code === 127) {
      marker(code === 127 ? "^?" : "^" + String.fromCharCode(code + 64));
    } else {
      plain += char;
    }
  }
  if (plain) fragment.append(plain);
  return fragment;
}

function diffCell(line, other, side) {
  const cell = el("div", {className: side});
  if (line === undefined) {
    cell.append(el("span", {className: "missing", textContent: side === "got" ? "(missing line)" : "(extra line)"}));
    return cell;
  }
  if (other === undefined || line === other) {
    cell.append(visible(line));
    return cell;
  }
  let start = 0;
  while (start < line.length && start < other.length && line[start] === other[start]) start++;
  let end = 0;
  while (end < line.length - start && end < other.length - start
    && line[line.length - 1 - end] === other[other.length - 1 - end]) end++;
  const middle = line.slice(start, line.length - end);
  cell.append(visible(line.slice(0, start)));
  if (middle) cell.append(el("mark", {}, visible(middle)));
  cell.append(visible(line.slice(line.length - end)));
  return cell;
}

function renderDiff(expected, got) {
  const lines = text => text === "" ? [] : text.split(/(?<=\n)/);
  const left = lines(expected);
  const right = lines(got);
  const grid = el("div", {className: "diff"},
    el("div", {className: "head ln", textContent: "#"}),
    el("div", {className: "head exp", textContent: "Expected"}),
    el("div", {className: "head got", textContent: "Got"}));
  if (!left.length && !right.length) left.push(""), right.push("");
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const changed = left[index] !== right[index];
    const cells = [el("div", {className: "ln", textContent: index + 1}),
      diffCell(left[index], right[index], "exp"), diffCell(right[index], left[index], "got")];
    for (const cell of cells) cell.classList.toggle("changed", changed);
    grid.append(...cells);
  }
  return grid;
}

function renderOutput() {
  const box = $("result");
  box.replaceChildren();
  if (!result) {
    box.append(el("p", {className: "placeholder", textContent: submitting
      ? "Compiling and grading…" : "Submit your code to compile it and run it against the hidden tests."}));
    return;
  }
  const passed = result.status === "PASS";
  box.append(el("p", {className: `headline ${passed ? "pass" : "fail"}`},
    icon(passed ? "pass" : "error"), [result.status, result.detail].filter(Boolean).join(" · ")));
  const found = parseProblems(result.diagnostics);
  box.append(...found.map(problemRow));
  if ("input" in result) box.append(el("strong", {textContent: "Input"}), el("pre", {textContent: result.input}));
  if ("expected" in result && "got" in result) {
    const squash = text => text.replace(/\s+/g, " ").trim();
    box.append(el("strong", {textContent: "Expected vs got"}));
    if (result.expected !== result.got && squash(result.expected) === squash(result.got)) {
      box.append(el("p", {className: "diff-note", textContent: catE
        ? "Only whitespace differs: compare the $ line ends and ^I tabs."
        : "Only whitespace differs. Turn on cat -e to see it."}));
    }
    box.append(renderDiff(result.expected, result.got));
  } else if ("expected" in result) {
    box.append(el("strong", {textContent: "Expected"}), el("pre", {}, visible(result.expected)));
  }
  if ("diagnostics" in result) {
    box.append(el("strong", {textContent: found.length ? "Compiler output" : "Diagnostics"}),
      el("pre", {textContent: result.diagnostics}));
  }
}

function showResult() {
  if (result) {
    setProblems(parseProblems(result.diagnostics));
    showPane("output");
  }
  renderOutput();
}

function editorPayload() {
  const scratch = models.get(SCRATCH);
  return {...context, source: currentSource(), ...(scratch ? {scratch: scratch.getValue()} : {})};
}


/* ---------- Terminal: run the student's own code ---------- */

/** Split an argument line like a shell: spaces separate, quotes group, $'..' understands \n and \t. */
function parseArgs(text) {
  const args = [];
  let current = null;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (/\s/.test(char)) {
      if (current !== null) args.push(current);
      current = null;
    } else if (char === "$" && text[index + 1] === "'") {
      current ??= "";
      index += 2;
      for (; index < text.length && text[index] !== "'"; index++) {
        if (text[index] === "\\" && index + 1 < text.length) {
          const next = text[++index];
          current += {n: "\n", t: "\t", r: "\r", v: "\v", f: "\f", 0: "\0", e: "\x1b"}[next] ?? next;
        } else current += text[index];
      }
      if (index >= text.length) throw Error("Unclosed $' quote in the arguments.");
    } else if (char === "'" || char === '"') {
      current ??= "";
      for (index++; index < text.length && text[index] !== char; index++) {
        if (char === '"' && text[index] === "\\" && '"\\$`'.includes(text[index + 1] ?? "")) index++;
        current += text[index];
      }
      if (index >= text.length) throw Error(`Unclosed ${char} quote in the arguments.`);
    } else if (char === "\\" && index + 1 < text.length) {
      current = (current ?? "") + text[++index];
    } else {
      current = (current ?? "") + char;
    }
  }
  if (current !== null) args.push(current);
  if (args.some(arg => arg.includes("\0"))) throw Error("Arguments cannot contain a NUL byte.");
  return args;
}

function programName() {
  return exercise?.kind === "program" ? "./" + exercise.files[0].replace(/\.c$/, "") : "./a.out";
}

function renderTerminal() {
  const box = $("terminal-output");
  box.replaceChildren();
  if (!terminalEntries.length) {
    box.append(el("p", {className: "placeholder", textContent: exercise?.kind === "function"
      ? `Write a main() in ${SCRATCH} that calls your function, then press Run. ${SCRATCH} is never graded.`
      : "Type arguments below and press Run to try your program, like in a shell."}));
  }
  for (const entry of terminalEntries) {
    const block = el("div", {className: "term-entry"},
      el("div", {className: "term-command"}, `$ ${entry.program} `, el("span", {className: "args", textContent: entry.argsText})));
    if (entry.pending) block.append(el("div", {className: "term-status", textContent: "Compiling and running…"}));
    if (entry.error) block.append(el("pre", {className: "term-err", textContent: entry.error}));
    if (entry.stage === "compile") block.append(el("pre", {className: "term-err", textContent: entry.diagnostics}));
    if (entry.stdout) block.append(el("pre", {className: "term-out"}, visible(entry.stdout)));
    if (entry.stderr) block.append(el("pre", {className: "term-err", textContent: entry.stderr}));
    if (entry.status) {
      block.append(el("div", {className: `term-status${entry.ok ? "" : " bad"}`, textContent:
        `[${entry.status}${entry.stage === "run" && !entry.stdout ? " · no output" : ""}${entry.truncated ? " · output truncated" : ""}]`}));
    }
    box.append(block);
  }
  box.scrollTop = box.scrollHeight;
}

async function runCode() {
  if (!exercise || $("workspace").hidden || running || submitting || restarting) return;
  showPane("terminal");
  const argsText = $("run-args").value.trim();
  if (argsText && runHistory.at(-1) !== argsText) runHistory.push(argsText);
  historyIndex = runHistory.length;
  const entry = {program: programName(), argsText, pending: true};
  terminalEntries.push(entry);
  let args;
  try {
    args = parseArgs(argsText);
  } catch (error) {
    Object.assign(entry, {pending: false, error: error.message});
    renderTerminal();
    return;
  }
  running = true;
  $("run-form").querySelector("button.primary").disabled = true;
  renderTerminal();
  const owner = exercise.id;
  try {
    await saveDraft();
    const data = await api("run", {...editorPayload(), args});
    Object.assign(entry, data);
    if (data.stage === "compile" && owner === exercise?.id) setProblems(parseProblems(data.diagnostics));
  } catch (error) {
    entry.error = error.message;
  } finally {
    entry.pending = false;
    running = false;
    $("run-form").querySelector("button.primary").disabled = false;
    renderTerminal();
  }
}

function scratchTemplate(item) {
  const headers = [...item.files, ...Object.keys(item.support || {})].filter(name => name.endsWith(".h"));
  const name = item.id.replace(/[^\w]/g, "");
  const prototype = item.description.split("\n").map(line => line.trim())
    .find(line => new RegExp(`^[A-Za-z_][\\w\\s*]*\\b${name}\\s*\\(.*\\)\\s*;$`).test(line));
  return [
    `/* ${SCRATCH}: your own tests. Run (Ctrl+Shift+Enter) compiles it with your`,
    "   files and runs it. It is never submitted or graded. */",
    "#include <stdio.h>",
    ...headers.map(header => `#include "${header}"`),
    "",
    prototype ? prototype.replace(/\s+/g, " ").replace(/^(\w+(?:\s+\w+)*?)\s+(\**\w+\s*\()/, "$1\t$2")
      : "/* Paste the function's prototype from the subject here. */",
    "",
    "int\tmain(int argc, char **argv)",
    "{",
    "\t(void)argc;",
    "\t(void)argv;",
    "\treturn (0);",
    "}",
    "",
  ].join("\n");
}

/* ---------- Monaco editor ---------- */

const C_KEYWORDS = ("auto break case char const continue default do double else enum extern float for "
  + "goto if inline int long register restrict return short signed sizeof static struct switch "
  + "typedef union unsigned void volatile while _Bool _Static_assert").split(" ");
const KEYWORD_SET = new Set(C_KEYWORDS);
const SYMBOL_RANK = {variable: 1, field: 2, type: 3, macro: 4, function: 5};
const IDENT = "[A-Za-z_]\\w*";

/** Blank out comments, string and character literals, keeping offsets so positions still line up. */
function stripCode(code) {
  return code.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?/g,
    match => match.replace(/[^\n]/g, " "));
}

/**
 * Find the names declared or used in every open file (sources, headers, and test.c) and guess what each is:
 * a function, #define, type, struct field, or variable. The word being typed is left out.
 */
function collectSymbols(current, skipStart, skipEnd) {
  const symbols = new Map();
  const add = (name, kind, file) => {
    if (KEYWORD_SET.has(name)) return;
    const previous = symbols.get(name);
    if (!previous || SYMBOL_RANK[kind] > SYMBOL_RANK[previous.kind]) symbols.set(name, {kind, file});
  };
  const allowed = (exercise?.allowed || "").split(",").map(name => name.trim())
    .filter(name => /^[a-z_]\w*$/.test(name) && name !== "none");
  for (const name of allowed) add(name, "function", "allowed");
  add("NULL", "macro", "");
  add("size_t", "type", "");
  for (const [file, model] of models) {
    let code = model.getValue();
    if (model === current) code = code.slice(0, skipStart) + " ".repeat(skipEnd - skipStart) + code.slice(skipEnd);
    code = stripCode(code);
    for (const [, name] of code.matchAll(new RegExp(`#\\s*define\\s+(${IDENT})`, "g"))) add(name, "macro", file);
    // Drop preprocessor lines so #include <stdio.h> does not suggest "stdio" or "h".
    code = code.replace(/^[ \t]*#[^\n]*/gm, line => line.replace(/[^\n]/g, " "));
    for (const [, body] of code.matchAll(/\b(?:struct|union)\s*\w*\s*\{([^{}]*)\}/g)) {
      for (const declaration of body.split(";")) {
        const match = declaration.match(new RegExp(`\\(\\s*\\*\\s*(${IDENT})\\s*\\)|(${IDENT})\\s*(?:\\[[^\\]]*\\]\\s*)*$`));
        const name = match?.[1] ?? match?.[2];
        if (name) add(name, "field", file);
      }
    }
    for (const [, name] of code.matchAll(new RegExp(`\\b(?:struct|union|enum)\\s+(${IDENT})`, "g"))) add(name, "type", file);
    for (const [, name] of code.matchAll(new RegExp(`\\btypedef\\s+(?:struct|union|enum)\\s*\\w*\\s*\\{[^{}]*\\}\\s*(${IDENT})\\s*;`, "g"))) {
      add(name, "type", file);
    }
    for (const [, name] of code.matchAll(new RegExp(`\\btypedef\\s+[^;{}]*?\\b(${IDENT})\\s*;`, "g"))) add(name, "type", file);
    for (const [, name] of code.matchAll(new RegExp(`(?:->|\\.)\\s*(${IDENT})`, "g"))) add(name, "field", file);
    for (const [, name] of code.matchAll(new RegExp(`\\b(${IDENT})\\s*\\(`, "g"))) add(name, "function", file);
    for (const [, name] of code.matchAll(new RegExp(`\\b(${IDENT})\\b`, "g"))) add(name, "variable", file);
  }
  return symbols;
}

function loadEditor() {
  if (editorReady) return editorReady;
  editorReady = new Promise((resolve, reject) => {
    if (!window.require?.config) {
      reject(Error("Monaco Editor could not load. Check the local editor files."));
      return;
    }
    window.require.config({paths: {vs: "/static/vendor/monaco/min/vs"}});
    window.require(["vs/editor/editor.main", "vs/basic-languages/cpp/cpp"], (_, cpp) => {
      try {
        const language = "rank02-c";
        monaco.languages.register({id: language});
        monaco.languages.setMonarchTokensProvider(language, cpp.language);
        monaco.languages.registerCompletionItemProvider(language, {
          triggerCharacters: [".", ">"],
          provideCompletionItems(model, position, context) {
            const line = model.getLineContent(position.lineNumber);
            const word = model.getWordUntilPosition(position);
            const before = line.slice(0, word.startColumn - 1);
            const member = /(->|\.)\s*$/.test(before) && !/\b\d+\.\s*$/.test(before);
            // ">" and "." only open the list for member access, not for comparisons or numbers.
            if (context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter && !member) {
              return {suggestions: []};
            }
            const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
            const full = model.getWordAtPosition(position);
            const skip = full ? [model.getOffsetAt({lineNumber: position.lineNumber, column: full.startColumn}),
              model.getOffsetAt({lineNumber: position.lineNumber, column: full.endColumn})] : [0, 0];
            const symbols = collectSymbols(model, ...skip);
            const kinds = monaco.languages.CompletionItemKind;
            const kindOf = {function: kinds.Function, macro: kinds.Constant, type: kinds.Struct,
              field: kinds.Field, variable: kinds.Variable};
            const hasOpeningParen = /^\s*\(/.test(line.slice(word.endColumn - 1));
            const suggestions = [];
            for (const [label, symbol] of symbols) {
              if (member !== (symbol.kind === "field")) continue;
              const call = symbol.kind === "function" && !hasOpeningParen;
              suggestions.push({
                label, kind: kindOf[symbol.kind], range, sortText: "0" + label,
                detail: symbol.file ? `${symbol.kind} · ${symbol.file}` : symbol.kind,
                insertText: call ? label + "($0)" : label,
                insertTextRules: call ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
              });
            }
            if (!member) {
              for (const label of C_KEYWORDS) {
                suggestions.push({label, kind: kinds.Keyword, insertText: label, range, sortText: "1" + label});
              }
            }
            return {suggestions};
          },
        });
        monaco.languages.setLanguageConfiguration(language, cpp.conf);
        // Dracula theme (draculatheme.com), matching the VS Code extension's colors.
        monaco.editor.defineTheme("rank02-dracula", {
          base: "vs-dark",
          inherit: true,
          rules: [
            {token: "", foreground: "F8F8F2"},
            {token: "comment", foreground: "6272A4"},
            {token: "keyword", foreground: "FF79C6"},
            {token: "keyword.directive", foreground: "FF79C6"},
            {token: "keyword.directive.include", foreground: "FF79C6"},
            {token: "type", foreground: "8BE9FD", fontStyle: "italic"},
            {token: "string", foreground: "F1FA8C"},
            {token: "string.include.identifier", foreground: "F1FA8C"},
            {token: "string.escape", foreground: "FF79C6"},
            {token: "number", foreground: "BD93F9"},
            {token: "operator", foreground: "FF79C6"},
            {token: "delimiter", foreground: "F8F8F2"},
            {token: "identifier", foreground: "F8F8F2"},
            {token: "annotation", foreground: "50FA7B"},
          ],
          colors: {
            "editor.background": "#282A36", "editor.foreground": "#F8F8F2",
            "editorGutter.background": "#282A36", "minimap.background": "#282A36",
            "editor.lineHighlightBackground": "#44475A75", "editor.lineHighlightBorder": "#44475A00",
            "editor.selectionBackground": "#44475A", "editor.inactiveSelectionBackground": "#44475A75",
            "editor.wordHighlightBackground": "#8BE9FD50", "editor.findMatchBackground": "#FFB86C80",
            "editor.findMatchHighlightBackground": "#FFFFFF40",
            "editorCursor.foreground": "#F8F8F0",
            "editorLineNumber.foreground": "#6272A4", "editorLineNumber.activeForeground": "#F8F8F2",
            "editorIndentGuide.background1": "#FFFFFF1A", "editorIndentGuide.activeBackground1": "#FFFFFF45",
            "editorRuler.foreground": "#44475A", "editorStickyScroll.background": "#282A36",
            "editorBracketHighlight.foreground1": "#F8F8F2", "editorBracketHighlight.foreground2": "#FF79C6",
            "editorBracketHighlight.foreground3": "#8BE9FD", "editorBracketHighlight.foreground4": "#50FA7B",
            "editorBracketHighlight.foreground5": "#BD93F9", "editorBracketHighlight.foreground6": "#FFB86C",
            "editorError.foreground": "#FF5555", "editorWarning.foreground": "#FFB86C",
            "editorInfo.foreground": "#8BE9FD",
            "editorWidget.background": "#21222C", "editorWidget.border": "#44475A",
            "editorSuggestWidget.background": "#21222C", "editorSuggestWidget.border": "#44475A",
            "editorSuggestWidget.selectedBackground": "#44475A", "editorSuggestWidget.highlightForeground": "#8BE9FD",
            "editorHoverWidget.background": "#21222C", "editorHoverWidget.border": "#6272A4",
            "focusBorder": "#6272A4",
            "scrollbarSlider.background": "#44475A80", "scrollbarSlider.hoverBackground": "#44475A",
            "scrollbarSlider.activeBackground": "#6272A4",
          },
        });
        editor = monaco.editor.create($("editor"), {
          model: null, theme: "rank02-dracula", automaticLayout: true,
          fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono").trim(),
          fontSize: 14, fontLigatures: false, mouseWheelZoom: true,
          minimap: {enabled: true, renderCharacters: false, maxColumn: 80},
          rulers: [80], stickyScroll: {enabled: true},
          bracketPairColorization: {enabled: true}, guides: {bracketPairs: "active", indentation: true},
          renderWhitespace: "selection", renderLineHighlight: "all",
          cursorBlinking: "smooth", cursorSmoothCaretAnimation: "on", smoothScrolling: true,
          scrollBeyondLastLine: true, padding: {top: 4},
          scrollbar: {vertical: "visible", horizontal: "auto", handleMouseWheel: true, alwaysConsumeMouseWheel: false},
          quickSuggestions: {other: "on", comments: "off", strings: "off"},
          suggestOnTriggerCharacters: true,
          inlineSuggest: {enabled: false}, wordBasedSuggestions: "off", tabCompletion: "on",
          parameterHints: {enabled: false}, hover: {enabled: true, delay: 300},
          fixedOverflowWidgets: true, accessibilitySupport: "auto",
        });
        const {KeyMod, KeyCode} = monaco;
        editor.addCommand(KeyMod.CtrlCmd | KeyCode.KeyS, () => { void saveDraft(); });
        editor.addCommand(KeyMod.CtrlCmd | KeyCode.Enter, () => $("submit").click());
        editor.addCommand(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Enter, () => { void runCode(); });
        editor.addCommand(KeyMod.CtrlCmd | KeyCode.KeyB, toggleSidebar);
        editor.addCommand(KeyMod.CtrlCmd | KeyCode.KeyJ, () => setPanel(document.body.classList.contains("no-panel")));
        editor.onDidChangeCursorPosition(({position}) => {
          $("status-cursor").textContent = `Ln ${position.lineNumber}, Col ${position.column}`;
        });
        resolve();
      } catch (error) {
        reject(error);
      }
    }, reject);
  }).catch(error => {
    editorReady = undefined;
    throw error;
  });
  return editorReady;
}

function updateEditorOptions() {
  editor.updateOptions({
    readOnly: submitting || restarting || Object.hasOwn(exercise.support || {}, file),
    ariaLabel: file,
  });
}

function fileButtons() {
  return document.querySelectorAll("#files [data-name], #file-tree [data-name]");
}

function updateDirty() {
  for (const button of fileButtons()) button.classList.toggle("dirty", dirty.has(button.dataset.name));
}

function selectFile(name, focus = false) {
  if (file && models.has(file)) viewStates.set(file, editor.saveViewState());
  file = name;
  editor.setModel(models.get(name));
  const view = viewStates.get(name);
  if (view) editor.restoreViewState(view);
  updateEditorOptions();
  for (const button of fileButtons()) {
    button.setAttribute("aria-selected", String(button.dataset.name === name));
  }
  $("breadcrumbs").replaceChildren(
    el("span", {textContent: exercise.name}), icon("chevron-right"),
    icon("file-code"), el("span", {textContent: name}),
  );
  const position = editor.getPosition();
  $("status-cursor").textContent = position ? `Ln ${position.lineNumber}, Col ${position.column}` : "";
  if (focus) editor.focus();
}

function currentSource() {
  return Object.fromEntries(exercise.files.map(name => [name, source[name] || ""]));
}

function saveDraft() {
  if (!draftTimer) return requests;
  clearTimeout(draftTimer);
  draftTimer = undefined;
  const payload = {...context, source: currentSource()};
  const saving = [...dirty];
  dirty.clear();
  updateDirty();
  requests = requests.then(() => api("draft", payload)).catch(error => {
    if (payload.exercise === context?.exercise) {
      for (const name of saving) dirty.add(name);
      updateDirty();
      message(error.message);
    }
  });
  return requests;
}

window.addEventListener("pagehide", () => {
  if (!draftTimer) return;
  const payload = {...context, source: currentSource()};
  fetch("/api/draft", {method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify(payload), keepalive: true}).catch(() => {});
});

async function openEditor(item, version) {
  const nextContext = {mode, exercise: item.id, exam_id: exam?.exam_id};
  const [draft] = await Promise.all([api("editor", nextContext), loadEditor()]);
  if (version !== routeVersion) return;
  exercise = item;
  context = nextContext;
  source = {...item.support, ...draft};
  $("level").textContent = `Level ${item.level}${mode === "exam" ? ` · ${exam.progress} of ${exam.total} passed` : ""}`;
  for (const [id, value] of Object.entries({
    "exercise-name": item.name, expected: item.expected, allowed: item.allowed, subject: item.description,
  })) $(id).textContent = value;
  editor.setModel(null);
  for (const model of models.values()) model.dispose();
  models.clear();
  viewStates.clear();
  dirty.clear();
  file = undefined;
  $("files").replaceChildren();
  $("file-tree").replaceChildren();
  const entries = [...item.files.map(name => ({name, editable: true})),
    ...Object.keys(item.support || {}).map(name => ({name, editable: false}))];
  if (item.kind === "function") entries.push({name: SCRATCH, editable: true, scratch: true});
  for (const {name, editable, scratch} of entries) {
    const title = scratch ? `${name} (your tests, never graded)` : editable ? name : `${name} (read-only)`;
    const tab = el("button", {type: "button", title}, icon(scratch ? "beaker" : "file-code"),
      el("span", {className: "name", textContent: name}));
    tab.setAttribute("role", "tab");
    if (!editable) tab.append(icon("lock"));
    const entry = el("button", {type: "button", className: "tree-item", title},
      icon(scratch ? "beaker" : "file-code"), el("span", {className: "name", textContent: name}));
    entry.setAttribute("role", "listitem");
    if (!editable || scratch) entry.append(el("span", {className: "tag", textContent: scratch ? "not graded" : "read-only"}));
    const initial = scratch ? store.get(`scratch.${item.id}`, null) ?? scratchTemplate(item) : source[name] || "";
    const model = monaco.editor.createModel(initial, "rank02-c");
    model.updateOptions({tabSize: 4, insertSpaces: false});
    if (scratch) {
      model.onDidChangeContent(() => {
        store.set(`scratch.${item.id}`, model.getValue());
      });
    } else if (editable) {
      model.onDidChangeContent(() => {
        source[name] = model.getValue();
        dirty.add(name);
        updateDirty();
        clearTimeout(draftTimer);
        draftTimer = setTimeout(saveDraft, 250);
      });
    }
    models.set(name, model);
    for (const button of [tab, entry]) {
      button.dataset.name = name;
      button.addEventListener("click", () => selectFile(name, true));
    }
    $("files").append(tab);
    $("file-tree").append(entry);
  }
  $("explorer-title").textContent = item.name;
  $("explorer").hidden = false;
  selectFile(item.files[0]);
  $("submit").disabled = submitting || restarting;
  $("restart").hidden = mode !== "exam";
  $("restart").disabled = submitting || restarting;
  $("status-exercise").textContent = `Level ${item.level} · ${item.name}`;
  $("status-cursor").hidden = false;
  $("run-program").textContent = programName();
  if (terminalFor !== `${context.mode}:${item.id}`) {
    terminalFor = `${context.mode}:${item.id}`;
    terminalEntries = [];
  }
  renderTerminal();
  setProblems([]);
  showResult();
  $("workspace").hidden = false;
  editor.layout();
  if (document.body.classList.contains("editor-focused")) editor.focus();
}

/* ---------- Sidebar views ---------- */

function outcomes(items, attempts) {
  const legacyIds = new Map(items.map(item => [JSON.stringify([item.level, item.name]), item.id]));
  const failed = new Set();
  const passed = new Set();
  for (const attempt of attempts) {
    const id = attempt.exercise_id ?? legacyIds.get(JSON.stringify([attempt.level, attempt.exercise]));
    if (attempt.status === "FAIL") failed.add(id);
    if (attempt.status === "PASS") passed.add(id);
  }
  return {failed, passed};
}

function renderLevels() {
  const list = $("level-list");
  list.replaceChildren();
  for (let index = 0; index < exam.total; index++) {
    const passed = index < exam.progress;
    const current = index === exam.progress && exam.status === "active";
    const row = el("li", {className: "tree-item"}, icon(passed ? "check" : current ? "dot" : "lock"),
      el("span", {className: "name", textContent: `Level ${index + 1}`}));
    if (current && exam.exercise) row.append(el("span", {className: "tag", textContent: exam.exercise.name}));
    if (current) row.setAttribute("aria-current", "true");
    list.append(row);
  }
}

function applyFilter() {
  const query = $("exercise-filter").value.trim().toLowerCase();
  let group;
  let groupVisible = false;
  const finishGroup = () => { if (group) group.hidden = !groupVisible; };
  for (const node of $("exercise-list").children) {
    if (node.classList.contains("tree-group")) {
      finishGroup();
      group = node;
      groupVisible = false;
    } else {
      node.hidden = !!query && !node.dataset.name.includes(query);
      groupVisible ||= !node.hidden;
    }
  }
  finishGroup();
}

function renderExercises(items, {passed, failed}) {
  const list = $("exercise-list");
  list.replaceChildren();
  let level;
  for (const item of items) {
    if (item.level !== level) {
      level = item.level;
      list.append(el("div", {className: "tree-group"}, icon("chevron-down"), `Level ${level}`));
    }
    const state = passed.has(item.id) ? "pass" : failed.has(item.id) ? "error" : "file-code";
    const option = el("button", {type: "button", className: "tree-item", tabIndex: item.id === practiceId ? 0 : -1,
      title: {pass: "Passed", error: "Failed", "file-code": "Not attempted"}[state]},
    icon(state), el("span", {className: "name", textContent: item.name}));
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(item.id === practiceId));
    option.dataset.name = item.name.toLowerCase();
    option.addEventListener("click", () => {
      document.body.classList.remove("show-sidebar-mobile");
      if (item.id === practiceId) return;
      practiceId = item.id;
      store.set("practice", practiceId);
      route();
    });
    list.append(option);
  }
  applyFilter();
}

function markPracticeOutcome(status) {
  const option = $("exercise-list").querySelector('[aria-selected="true"]');
  const current = option?.querySelector(".ci");
  if (!current || current.classList.contains("ci-pass")) return;
  current.replaceWith(icon(status === "PASS" ? "pass" : "error"));
  option.title = status === "PASS" ? "Passed" : "Failed";
}

$("exercise-list").addEventListener("keydown", event => {
  if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
  const options = [...$("exercise-list").querySelectorAll(".tree-item:not([hidden])")];
  const index = options.indexOf(document.activeElement);
  const next = options[clamp(index + (event.key === "ArrowDown" ? 1 : -1), 0, options.length - 1)];
  if (next) {
    event.preventDefault();
    next.focus();
  }
});

/* ---------- Routing ---------- */

async function route(keepResult = false, practicePass = "") {
  const version = ++routeVersion;
  const nextMode = ["practice", "history"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "exam";
  try {
    await saveDraft();
    const state = await api("state");
    if (version !== routeVersion) return;
    mode = nextMode;
    syncExam(state);
    if (mode === "history" || (mode === "exam" && exam.status !== "active")) {
      setEditorFocusMode(false);
    }
    if (!keepResult) result = undefined;
    for (const id of [...SECTIONS, ...SIDE_SECTIONS]) $(id).hidden = true;
    for (const link of document.querySelectorAll("#activity a")) {
      if (link.hash === "#" + mode) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    const [modeIcon, modeName] = MODES[mode];
    $("sidebar-title").textContent = modeName;
    $("status-mode").replaceChildren(icon(modeIcon), el("span", {textContent: modeName}));
    $("status-exercise").textContent = "";
    $("status-cursor").hidden = true;
    message();
    if (mode === "exam") {
      renderLevels();
      $("exam-side").hidden = false;
      if (exam.status === "active") {
        if (!exam.exercise) throw Error("Restore the missing exercise to the pool to resume this exam.");
        await openEditor(exam.exercise, version);
      } else {
        durationInput.value = exam.duration;
        $("exam-heading").textContent = {ready: "Exam Rank 02", complete: "Exam complete", expired: "Time expired"}[exam.status];
        $("exam-summary").textContent = exam.status === "ready"
          ? "Solve one C exercise per level. A passing submission unlocks the next level."
          : `${exam.progress} of ${exam.total} levels passed.`;
        $("exam-outcome").hidden = !result;
        $("exam-outcome").textContent = result ? [result.status, result.detail].filter(Boolean).join(" · ") : "";
        $("exam-outcome").className = result?.status.toLowerCase() || "";
        $("welcome").hidden = false;
      }
    } else if (mode === "practice") {
      if (!pool) pool = await api("exercises");
      const attempts = await api("history");
      if (version !== routeVersion) return;
      const results = outcomes(pool, attempts);
      const available = $("retry-failed").checked
        ? pool.filter(item => results.failed.has(item.id) && !results.passed.has(item.id)) : pool;
      if (!available.some(item => item.id === practiceId)) practiceId = available[0]?.id ?? null;
      renderExercises(available, results);
      const status = $("retry-status");
      const empty = available.length ? "" : "No failed exercises left to retry.";
      status.textContent = [practicePass, empty].filter(Boolean).join(" ");
      status.hidden = !status.textContent;
      $("practice").hidden = false;
      if (practiceId) {
        await openEditor(available.find(item => item.id === practiceId), version);
      } else {
        setEditorFocusMode(false);
      }
    } else {
      const attempts = await api("history");
      if (version !== routeVersion) return;
      $("rows").replaceChildren();
      for (const entry of attempts) {
        const row = $("rows").insertRow();
        const values = [new Date(entry.at).toLocaleString(), entry.mode, entry.exercise,
          entry.level, duration(entry.seconds), entry.status];
        for (const value of values) row.insertCell().textContent = value;
        row.lastElementChild.className = entry.status.toLowerCase();
      }
      const passes = attempts.filter(entry => entry.status === "PASS");
      $("history-summary").replaceChildren(...[
        ["history", "Submissions", attempts.length],
        ["pass", "Passed", passes.length],
        ["error", "Failed", attempts.length - passes.length],
        ["check", "Exercises passed", new Set(passes.map(entry => entry.exercise_id ?? entry.exercise)).size],
      ].map(([name, label, count]) => el("li", {className: "tree-item"}, icon(name),
        el("span", {className: "name", textContent: label}), el("span", {className: "tag", textContent: count}))));
      $("history-side").hidden = false;
      $("history-table").hidden = !attempts.length;
      $("empty-history").hidden = !!attempts.length;
      $("history").hidden = false;
    }
    if (version !== routeVersion) return;
    const editing = !$("workspace").hidden;
    $("command-title").textContent = [editing && exercise.name, modeName, "Exam Rank 02"].filter(Boolean).join(" — ");
    $("statusbar").classList.toggle("idle", !editing);
    if (!editing) {
      setProblems([]);
      renderOutput();
    }
  } catch (error) {
    if (version === routeVersion) message(error.message);
  }
}

/* ---------- Actions ---------- */

$("start-form").addEventListener("submit", async event => {
  event.preventDefault();
  try {
    await api("start", {minutes: Number(durationInput.value)});
    await route();
  } catch (error) {
    message(error.message);
  }
});

$("restart").addEventListener("click", async () => {
  if (mode !== "exam" || submitting || restarting) return;
  if (!window.confirm("Restart this exam? This clears its drafts and starts a new timer at level 1.")) return;
  restarting = true;
  updateEditorOptions();
  $("restart").disabled = $("submit").disabled = true;
  try {
    await saveDraft();
    await api("restart", {exam_id: exam.exam_id});
    await route();
  } catch (error) {
    message(error.message);
  } finally {
    restarting = false;
    if (exercise && file) updateEditorOptions();
    $("restart").disabled = $("submit").disabled = false;
  }
});

$("submit").addEventListener("click", async () => {
  if (submitting || restarting || !exercise || $("workspace").hidden) return;
  const version = routeVersion;
  const payload = {...context, source: currentSource()};
  const label = $("submit").querySelector(".label");
  submitting = true;
  $("submit").disabled = true;
  $("restart").disabled = true;
  label.textContent = "Grading…";
  updateEditorOptions();
  message();
  result = undefined;
  showResult();
  showPane("output");
  try {
    await saveDraft();
    const response = await api("submit", payload);
    syncExam(response.exam);
    if (version !== routeVersion) {
      if (mode === "exam") await route();
      return;
    }
    result = response.result;
    if (mode === "exam" && (result.status === "PASS" || exam.status !== "active")) {
      await route(true);
    } else if (mode === "practice" && result.status === "PASS" && $("retry-failed").checked) {
      await route(false, `PASS · ${exercise.name}`);
    } else {
      if (mode === "practice") markPracticeOutcome(result.status);
      showResult();
    }
  } catch (error) {
    message(error.message);
  } finally {
    submitting = false;
    $("submit").disabled = false;
    $("restart").disabled = false;
    label.textContent = "Submit";
    if (exercise && file) updateEditorOptions();
    if (!result) showResult();
  }
});

durationInput.addEventListener("input", tick);
$("toggle-sidebar").addEventListener("click", toggleSidebar);
$("toggle-panel").addEventListener("click", () => setPanel(false));
$("focus-editor").addEventListener("click", () => {
  const enabled = !document.body.classList.contains("editor-focused");
  setEditorFocusMode(enabled);
  editor.layout();
  if (enabled) editor.focus();
});
$("exercise-filter").addEventListener("input", applyFilter);
for (const tab of document.querySelectorAll(".panel-tab")) {
  tab.addEventListener("click", () => showPane(tab.dataset.pane));
}
$("cat-e").checked = catE;
$("cat-e").addEventListener("change", () => {
  catE = $("cat-e").checked;
  store.set("catE", catE);
  renderOutput();
  renderTerminal();
});
$("run-form").addEventListener("submit", event => {
  event.preventDefault();
  void runCode();
});
$("clear-terminal").addEventListener("click", () => {
  terminalEntries = [];
  renderTerminal();
  $("run-args").focus();
});
$("run-args").addEventListener("keydown", event => {
  if (!["ArrowUp", "ArrowDown"].includes(event.key) || !runHistory.length) return;
  event.preventDefault();
  historyIndex = clamp(historyIndex + (event.key === "ArrowUp" ? -1 : 1), 0, runHistory.length);
  $("run-args").value = runHistory[historyIndex] ?? "";
});
$("retry-failed").addEventListener("change", () => route());
document.addEventListener("keydown", event => {
  if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key === "b") toggleSidebar();
  else if (key === "j" && !$("workspace").hidden) setPanel(document.body.classList.contains("no-panel"));
  else if (key === "enter" && event.shiftKey && !$("workspace").hidden) void runCode();
  else if (key === "enter" && !$("workspace").hidden) $("submit").click();
  else return;
  event.preventDefault();
});
window.addEventListener("hashchange", () => {
  setEditorFocusMode(false);
  document.body.classList.remove("show-sidebar-mobile");
  route();
});
// Monaco rejects in-flight suggestion requests with "Canceled" when typing moves on; that is expected.
window.addEventListener("unhandledrejection", event => {
  if (event.reason?.name === "Canceled" || event.reason?.message === "Canceled") event.preventDefault();
});
setInterval(tick, 250);
route();
