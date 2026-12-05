"use strict";

const $ = id => document.getElementById(id);
let editor;
let editorReady;
const models = new Map();
const viewStates = new Map();
const durationInput = $("minutes");
const sections = ["welcome", "practice", "workspace", "history"];
let exam, pool, mode, exercise, context, file, source;
let clockEnd = 0;
let result;
let routeVersion = 0;
let draftTimer;
let requests = Promise.resolve();
let submitting = false;
let restarting = false;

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
  let remaining = mode === "exam" && exam.status === "ready"
    ? (Number(durationInput.value) || 180) * 60 : exam.remaining;
  if (exam.status === "active") remaining = Math.max(0, (clockEnd - performance.now()) / 1000);
  $("clock-label").textContent = mode === "practice" && exam.status === "active" ? "Exam running" : "Exam time";
  $("clock").textContent = duration(remaining);
  if (exam.status === "active" && remaining <= 0 && !submitting) {
    exam.status = "expired";
    exam.remaining = 0;
    if (mode === "exam") route();
  }
}

function showResult() {
  const box = $("result");
  box.replaceChildren();
  box.hidden = !result;
  if (!result) return;
  const title = document.createElement("p");
  title.textContent = [result.status, result.detail].filter(Boolean).join(" · ");
  title.className = result.status.toLowerCase();
  box.append(title);
  for (const [key, label] of [["input", "Input"], ["expected", "Expected"], ["got", "Got"], ["diagnostics", "Diagnostics"]]) {
    if (!(key in result)) continue;
    const heading = document.createElement("strong");
    heading.textContent = label;
    const pre = document.createElement("pre");
    pre.textContent = key === "expected" || key === "got"
      ? JSON.stringify(result[key]) : result[key];
    box.append(heading, pre);
  }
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
        monaco.editor.defineTheme("rank02-dracula", {
          base: "vs-dark",
          inherit: true,
          rules: [
            {token: "comment", foreground: "9BA8D0"},
            {token: "keyword", foreground: "FF79C6"},
            {token: "keyword.directive", foreground: "FFB86C"},
            {token: "type", foreground: "8BE9FD"},
            {token: "string", foreground: "F1FA8C"},
            {token: "number", foreground: "BD93F9"},
            {token: "operator", foreground: "FF79C6"},
          ],
          colors: {
            "editor.background": "#282A36", "editor.foreground": "#F8F8F2",
            "editor.lineHighlightBackground": "#343746", "editor.selectionBackground": "#44475A",
            "editorCursor.foreground": "#F8F8F2", "editorLineNumber.foreground": "#A9B4D9",
            "editorLineNumber.activeForeground": "#F8F8F2",
          },
        });
        editor = monaco.editor.create($("editor"), {
          model: null, theme: "rank02-dracula", automaticLayout: true,
          fontFamily: 'ui-monospace, "Cascadia Mono", Consolas, monospace', fontSize: 15,
          minimap: {enabled: false}, scrollBeyondLastLine: false, padding: {top: 12},
          scrollbar: {vertical: "visible", horizontal: "auto", handleMouseWheel: true, alwaysConsumeMouseWheel: false},
          quickSuggestions: {other: "on", comments: "off", strings: "off"},
          suggestOnTriggerCharacters: true,
          inlineSuggest: {enabled: false}, wordBasedSuggestions: "currentDocument", tabCompletion: "on",
          parameterHints: {enabled: false}, hover: {enabled: false},
          accessibilitySupport: "auto",
        });
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => { void saveDraft(); });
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

function setEditorFocusMode(enabled) {
  document.body.classList.toggle("editor-focused", enabled);
  const button = $("focus-editor");
  button.setAttribute("aria-pressed", String(enabled));
  button.textContent = enabled ? "Exit focus" : "Focus editor";
}

function selectFile(name, focus = false) {
  if (file) viewStates.set(file, editor.saveViewState());
  file = name;
  editor.setModel(models.get(name));
  const view = viewStates.get(name);
  if (view) editor.restoreViewState(view);
  updateEditorOptions();
  for (const button of $("files").children) {
    button.setAttribute("aria-pressed", button.dataset.name === name);
  }
  if (focus) editor.focus();
}

function saveDraft() {
  if (!draftTimer) return requests;
  clearTimeout(draftTimer);
  draftTimer = undefined;
  const payload = {...context, source: Object.fromEntries(exercise.files.map(name => [name, source[name] || ""]))};
  requests = requests.then(() => api("draft", payload)).catch(error => {
    if (payload.exercise === context?.exercise) message(error.message);
  });
  return requests;
}

window.addEventListener("pagehide", () => {
  if (!draftTimer) return;
  const payload = {...context, source: Object.fromEntries(exercise.files.map(name => [name, source[name] || ""]))};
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
  file = undefined;
  $("files").replaceChildren();
  for (const name of [...item.files, ...Object.keys(item.support || {})]) {
    const button = document.createElement("button");
    button.textContent = name;
    button.dataset.name = name;
    const model = monaco.editor.createModel(source[name] || "", "rank02-c");
    model.updateOptions({tabSize: 4, insertSpaces: false});
    if (item.files.includes(name)) {
      model.onDidChangeContent(() => {
        source[name] = model.getValue();
        clearTimeout(draftTimer);
        draftTimer = setTimeout(saveDraft, 250);
      });
    }
    models.set(name, model);
    button.addEventListener("click", () => selectFile(name, true));
    $("files").append(button);
  }
  selectFile(item.files[0]);
  $("submit").disabled = submitting || restarting;
  $("restart").hidden = mode !== "exam";
  $("restart").disabled = submitting || restarting;
  showResult();
  $("workspace").hidden = false;
  editor.layout();
  if (document.body.classList.contains("editor-focused")) editor.focus();
}

function failedExercises(items, attempts) {
  const legacyIds = new Map(items.map(item => [JSON.stringify([item.level, item.name]), item.id]));
  const failed = new Set();
  const passed = new Set();
  for (const attempt of attempts) {
    const id = attempt.exercise_id ?? legacyIds.get(JSON.stringify([attempt.level, attempt.exercise]));
    if (attempt.status === "FAIL") failed.add(id);
    if (attempt.status === "PASS") passed.add(id);
  }
  return items.filter(item => failed.has(item.id) && !passed.has(item.id));
}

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
    for (const section of sections) $(section).hidden = true;
    for (const link of document.querySelectorAll("nav a")) {
      if (link.hash === "#" + mode) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    message();
    if (mode === "exam") {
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
      const retry = $("retry-failed").checked;
      const available = retry ? failedExercises(pool, await api("history")) : pool;
      if (version !== routeVersion) return;
      const select = $("exercise-select");
      const previous = select.value;
      select.replaceChildren();
      for (const item of available) select.add(new Option(`Level ${item.level} · ${item.name}`, item.id));
      if (available.some(item => item.id === previous)) select.value = previous;
      select.disabled = !available.length;
      const status = $("retry-status");
      const empty = available.length ? "" : "No failed exercises left to retry.";
      status.textContent = [practicePass, empty].filter(Boolean).join(" ");
      status.hidden = !status.textContent;
      $("practice").hidden = false;
      if (select.value) {
        await openEditor(available.find(item => item.id === select.value), version);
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
      $("history-table").hidden = !attempts.length;
      $("empty-history").hidden = !!attempts.length;
      $("history").hidden = false;
    }
  } catch (error) {
    if (version === routeVersion) message(error.message);
  }
}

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
  const version = routeVersion;
  const payload = {...context, source: Object.fromEntries(exercise.files.map(name => [name, source[name] || ""]))};
  submitting = true;
  $("submit").disabled = true;
  $("restart").disabled = true;
  $("submit").textContent = "Grading…";
  updateEditorOptions();
  message();
  result = undefined;
  showResult();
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
    } else showResult();
  } catch (error) {
    message(error.message);
  } finally {
    submitting = false;
    $("submit").disabled = false;
    $("restart").disabled = false;
    $("submit").textContent = "Submit";
    if (exercise && file) updateEditorOptions();
  }
});

durationInput.addEventListener("input", tick);
$("focus-editor").addEventListener("click", () => {
  const enabled = !document.body.classList.contains("editor-focused");
  setEditorFocusMode(enabled);
  editor.layout();
  if (enabled) editor.focus();
});
$("exercise-select").addEventListener("change", () => route());
$("retry-failed").addEventListener("change", () => route());
window.addEventListener("hashchange", () => {
  setEditorFocusMode(false);
  route();
});
setInterval(tick, 250);
route();
