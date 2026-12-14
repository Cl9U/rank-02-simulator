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

function showResult() {
  const box = $("result");
  box.replaceChildren();
  const problems = parseProblems(result?.diagnostics);
  applyMarkers(problems);
  $("status-errors").textContent = problems.filter(problem => problem.severity === "error").length;
  $("status-warnings").textContent = problems.filter(problem => problem.severity === "warning").length;
  $("problem-count").textContent = problems.length;
  $("problem-count").hidden = !problems.length;
  if (!result) {
    box.append(el("p", {className: "placeholder", textContent: submitting
      ? "Compiling and grading…" : "Submit your code to compile it and run it against the hidden tests."}));
    return;
  }
  const passed = result.status === "PASS";
  box.append(el("p", {className: `headline ${passed ? "pass" : "fail"}`},
    icon(passed ? "pass" : "error"), [result.status, result.detail].filter(Boolean).join(" · ")));
  for (const problem of problems) {
    const row = el("button", {type: "button", className: "problem"},
      icon(problem.severity === "note" ? "info" : problem.severity),
      el("span", {textContent: problem.text}),
      el("span", {className: "where", textContent: `${problem.file} [Ln ${problem.line}, Col ${problem.column}]`}));
    row.addEventListener("click", () => revealProblem(problem));
    box.append(row);
  }
  for (const [key, label] of [["input", "Input"], ["expected", "Expected"], ["got", "Got"],
    ["diagnostics", problems.length ? "Compiler output" : "Diagnostics"]]) {
    if (!(key in result)) continue;
    box.append(el("strong", {textContent: label}), el("pre", {textContent:
      key === "expected" || key === "got" ? JSON.stringify(result[key]) : result[key]}));
  }
  setPanel(true);
}

/* ---------- Monaco editor ---------- */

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
        const keywords = ("auto break case char const continue default do double else enum extern float for "
          + "goto if inline int long register restrict return short signed sizeof static struct switch "
          + "typedef union unsigned void volatile while _Bool _Static_assert").split(" ");
        monaco.languages.registerCompletionItemProvider(language, {
          provideCompletionItems(model, position) {
            const word = model.getWordUntilPosition(position);
            const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
            const allowedFunctions = (exercise?.allowed || "").split(",").map(name => name.trim())
              .filter(name => /^[a-z_]\w*$/.test(name) && name !== "none");
            const functions = new Set(allowedFunctions);
            for (const fileModel of models.values()) {
              const code = fileModel.getValue().replace(
                /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, " ",
              );
              for (const [, name] of code.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
                if (!keywords.includes(name) && name !== "sizeof") functions.add(name);
              }
            }
            const hasOpeningParen = /^\s*\(/.test(model.getLineContent(position.lineNumber).slice(word.endColumn - 1));
            const kinds = monaco.languages.CompletionItemKind;
            const suggestions = keywords.map(label => ({label, kind: kinds.Keyword, insertText: label, range}));
            for (const label of functions) {
              suggestions.push({
                label, kind: kinds.Function, detail: "C function", range,
                insertText: hasOpeningParen ? label : label + "($0)",
                insertTextRules: hasOpeningParen ? undefined : monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
              });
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
          inlineSuggest: {enabled: false}, wordBasedSuggestions: "currentDocument", tabCompletion: "on",
          parameterHints: {enabled: false}, hover: {enabled: true, delay: 300},
          fixedOverflowWidgets: true, accessibilitySupport: "auto",
        });
        const {KeyMod, KeyCode} = monaco;
        editor.addCommand(KeyMod.CtrlCmd | KeyCode.KeyS, () => { void saveDraft(); });
        editor.addCommand(KeyMod.CtrlCmd | KeyCode.Enter, () => $("submit").click());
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
  for (const name of [...item.files, ...Object.keys(item.support || {})]) {
    const editable = item.files.includes(name);
    const tab = el("button", {type: "button", title: editable ? name : `${name} (read-only)`},
      icon("file-code"), el("span", {className: "name", textContent: name}));
    tab.setAttribute("role", "tab");
    if (!editable) tab.append(icon("lock"));
    const entry = el("button", {type: "button", className: "tree-item"},
      icon("file-code"), el("span", {className: "name", textContent: name}));
    entry.setAttribute("role", "listitem");
    if (!editable) entry.append(el("span", {className: "tag", textContent: "read-only"}));
    const model = monaco.editor.createModel(source[name] || "", "rank02-c");
    model.updateOptions({tabSize: 4, insertSpaces: false});
    if (editable) {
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
    if (!editing) showResult();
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
  setPanel(true);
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
$("retry-failed").addEventListener("change", () => route());
document.addEventListener("keydown", event => {
  if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key === "b") toggleSidebar();
  else if (key === "j" && !$("workspace").hidden) setPanel(document.body.classList.contains("no-panel"));
  else if (key === "enter" && !$("workspace").hidden) $("submit").click();
  else return;
  event.preventDefault();
});
window.addEventListener("hashchange", () => {
  setEditorFocusMode(false);
  document.body.classList.remove("show-sidebar-mobile");
  route();
});
setInterval(tick, 250);
route();
