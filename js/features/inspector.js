// Dev mode: click a value in the UI to edit it in place.
//
// Binding values are declared once, here, and applied by the renderer through markBind().
// Kinds decide the editor and the parser:
//   ms      - milliseconds, typed as "m:ss" / "h:mm:ss" or as a number of minutes with "m"
//   minutes - a decimal number of minutes (estimates)
//   text    - free text (task names go through the duplicate check)
//   bool    - a checkbox
//   iso     - a timestamp typed as YYYY-MM-DD HH:MM
//
// The task currently being timed is locked for time edits: writing its elapsed time mid-segment
// would corrupt the running split (its estimate and name stay editable).
import { $ } from "../core/dom.js";
import { state, findTask, mutate, save, commit, sanitize, replaceState } from "../core/state.js";
import { view, refresh } from "../core/view.js";
import { nameTaken } from "../core/names.js";
import { renameInHistory, persistRuns, store as runStore } from "../core/runs.js";
import * as lib from "../core/library.js";
import { devMode } from "./prefs.js";
import { toast } from "../ui/toast.js";

/* ---------- helpers ---------- */
export function parseDuration(input, kind) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  // "25m" or a bare number: minutes
  const mins = raw.match(/^([\d.]+)\s*m(in)?$/i);
  if (mins) return Math.round(parseFloat(mins[1]) * 60000);
  const parts = raw.split(":").map((p) => p.trim());
  if (parts.length === 2) {
    const m = Number(parts[0]), s = Number(parts[1]);
    if (!Number.isFinite(m) || !Number.isFinite(s)) return null;
    return Math.round((m * 60 + s) * 1000);
  }
  if (parts.length === 3) {
    const h = Number(parts[0]), m = Number(parts[1]), s = Number(parts[2]);
    if (![h, m, s].every(Number.isFinite)) return null;
    return Math.round((h * 3600 + m * 60 + s) * 1000);
  }
  return null;
}

/* "12:34" / "1:02:03" for editing - same shape accepted back. */
export function toDurationInput(ms) {
  ms = Math.max(0, Math.round(ms / 1000) * 1000);
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

function toIsoInput(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fromIsoInput(s) {
  const t = Date.parse(String(s).replace(" ", "T"));
  return Number.isFinite(t) ? t : null;
}

/* ---------- binding registry ----------
 * A binding says "this element edits this value". The renderer tags elements with markBind().
 */
function taskOf(el) {
  const li = el.closest("[data-id]");
  return li && li.dataset.id ? findTask(li.dataset.id) : null;
}

function isTimingTask(t) {
  return state.running && state.selectedId === (t && t.id);
}

const NOT_EDITABLE = "Stop the timer on this task before editing its time.";

function locked() {
  toast("That value can't be edited right now.", { type: "error" });
}

function renderAll() { refresh(); }

const BINDINGS = {
  "task.elapsed": {
    kind: "ms",
    read: (el) => {
      const t = taskOf(el);
      return { value: t ? t.elapsed : 0, editable: !isTimingTask(t), why: NOT_EDITABLE, focusTask: t };
    },
    write: (v, el) => {
      const t = taskOf(el);
      if (!t) return;
      if (isTimingTask(t)) { locked(); return; }
      mutate(() => { t.elapsed = v; });
    },
    text: toDurationInput,
  },
  "task.est": {
    kind: "minutes",
    read: (el) => {
      const t = taskOf(el);
      // Estimate edits are allowed even while the task is running.
      return { value: t ? t.est / 60000 : 0, editable: true, focusTask: t };
    },
    write: (v, el) => {
      const t = taskOf(el);
      if (t) mutate(() => { t.est = Math.max(0, v) * 60000; });
    },
    text: (v) => String(+(Number(v) || 0).toFixed(2)),
  },
  "task.name": {
    kind: "text",
    read: (el) => {
      const t = taskOf(el);
      return { value: t ? t.name : "", editable: !!t, focusTask: t };
    },
    write: (v, el) => {
      const t = taskOf(el);
      if (!t) return;
      if (nameTaken(state.tasks, v, t.id)) { toast(`"${v}" is already a task name.`, { type: "error" }); return; }
      const old = t.name;
      mutate(() => { t.name = v; });
      renameInHistory(old, v);
    },
    text: (v) => String(v),
  },
  "task.done": {
    kind: "bool",
    read: (el) => {
      const t = taskOf(el);
      return { value: !!(t && t.done), editable: !!t, focusTask: t };
    },
    write: (v, el) => {
      const t = taskOf(el);
      if (t) mutate(() => { t.done = !!v; });
    },
  },
  "task.active": {
    kind: "bool",
    read: (el) => {
      const t = taskOf(el);
      return { value: !(t && t.active === false), editable: !!t, focusTask: t };
    },
    write: (v, el) => {
      const t = taskOf(el);
      if (t) mutate(() => { t.active = !!v; });
    },
  },
  "task.logHistory": {
    kind: "bool",
    read: (el) => {
      const t = taskOf(el);
      return { value: !(t && t.logHistory === false), editable: !!t, focusTask: t };
    },
    write: (v, el) => {
      const t = taskOf(el);
      if (t) mutate(() => { t.logHistory = !!v; });
    },
  },
  "task.created": {
    kind: "iso",
    read: (el) => {
      const t = taskOf(el);
      return { value: t ? t.created : 0, editable: !!t, focusTask: t };
    },
    write: (v, el) => {
      const t = taskOf(el);
      if (t && v != null) mutate(() => { t.created = v; });
    },
    text: toIsoInput,
  },
  "app.offTrack": {
    kind: "ms",
    read: () => ({ value: state.offTrack, editable: true }),
    write: (v) => mutate(() => { state.offTrack = Math.max(0, v); }),
    text: toDurationInput,
  },
  "app.totalAccum": {
    kind: "ms",
    read: () => ({ value: state.totalAccum, editable: true }),
    write: (v) => mutate(() => { state.totalAccum = Math.max(0, v); }),
    text: toDurationInput,
  },
  "app.segStart": {
    kind: "iso",
    read: () => ({ value: state.segStart, editable: true }),
    write: (v) => { if (v != null) mutate(() => { state.segStart = v; }); },
    text: toIsoInput,
  },
  "app.updatedAt": {
    kind: "iso",
    read: () => ({ value: state.updatedAt, editable: true }),
    write: (v) => { if (v != null) { commit(); state.updatedAt = v; save(); } },
    text: toIsoInput,
  },
  "app.running": {
    kind: "bool",
    read: () => ({ value: state.running, editable: true }),
    write: (v) => mutate(() => { state.running = !!v; if (v && !state.segStart) state.segStart = Date.now(); }),
  },
};

/* The renderer calls this on any element whose value should be editable in dev mode.
   Outside dev mode it is a no-op, so normal rendering pays nothing. */
export function markBind(el, bind) {
  if (!el) return;
  if (!devMode() || !BINDINGS[bind]) {
    if (el.dataset.bind) { el.removeAttribute("data-bind"); el.classList.remove("bind"); }
    return;
  }
  el.dataset.bind = bind;
  el.classList.add("bind");
  el.title = "Dev mode: click to edit";
  el.setAttribute("role", "button");
  el.tabIndex = 0;
}

/* ---------- editor ---------- */
let editor = null; // { el, bind, input, original }

function openEditor(el, bind) {
  if (editor) closeEditor(true);
  const spec = BINDINGS[bind];
  const info = spec.read(el);
  if (!info || !info.editable) {
    toast(info && info.why ? info.why : "This value can't be edited right now.", { type: "error" });
    return;
  }
  const input = document.createElement("input");
  input.className = "bindInput";
  if (spec.kind === "bool") {
    input.type = "checkbox";
    input.checked = !!info.value;
    input.onchange = () => commitEditor(true);
  } else {
    input.type = "text";
    input.value = spec.text ? spec.text(info.value) : String(info.value);
    input.autocomplete = "off";
    input.spellcheck = false;
  }
  input.dataset.kind = spec.kind;
  el.replaceChildren(input);
  el.classList.add("editing");
  input.focus();
  if (input.select) input.select();
  editor = { el, bind, input, original: spec.text ? spec.text(info.value) : String(info.value), spec };

  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && spec.kind !== "bool") { e.preventDefault(); commitEditor(true); }
    else if (e.key === "Escape") { e.preventDefault(); commitEditor(false); }
  });
  input.addEventListener("blur", () => { if (editor && spec.kind !== "bool") commitEditor(true); });
}

function commitEditor(save) {
  const ed = editor;
  if (!ed) return;
  editor = null;
  const { el, input, spec, bind } = ed;
  let value;
  if (!save) { renderAll(); return; }
  if (spec.kind === "bool") value = input.checked;
  else if (spec.kind === "ms") {
    value = parseDuration(input.value, "ms");
    if (value == null) { toast("Use m:ss or h:mm:ss (or '25m').", { type: "error" }); renderAll(); return; }
  } else if (spec.kind === "minutes") {
    const n = parseFloat(input.value);
    if (Number.isNaN(n)) { toast("Enter a number of minutes.", { type: "error" }); renderAll(); return; }
    value = n;
  } else if (spec.kind === "iso") {
    value = fromIsoInput(input.value);
    if (value == null) { toast("Use YYYY-MM-DD HH:MM.", { type: "error" }); renderAll(); return; }
  } else {
    value = input.value.trim();
    if (!value) { renderAll(); return; }
  }
  el.classList.remove("editing");
  try {
    spec.write(value, el);
  } catch (err) {
    toast("Edit failed: " + err.message, { type: "error" });
  }
  renderAll();
}

function closeEditor(save) {
  if (!editor) return;
  commitEditor(save);
}

/* ---------- raw JSON (whole state / library / history) ---------- */
export function openDevJson() {
  const box = $("#devJson");
  box.value = JSON.stringify({ app: "timer-organizer-devtools", state, library: lib.store, runs: runStore }, null, 2);
  $("#devJsonMsg").textContent = "";
  $("#devJsonDlg").showModal();
}

function applyDevJson() {
  const msg = $("#devJsonMsg");
  try {
    const raw = JSON.parse($("#devJson").value);
    const next = sanitize(raw.state || raw);
    next.running = false;
    next.segStart = 0;
    replaceState(next);
    if (raw.library && Array.isArray(raw.library.entries)) {
      lib.store.entries = raw.library.entries.map(lib.cleanEntry);
      lib.store.tombstones = raw.library.tombstones || {};
      lib.persistLibrary();
    }
    if (raw.runs && Array.isArray(raw.runs.runs)) {
      runStore.runs = raw.runs.runs;
      runStore.tombstones = raw.runs.tombstones || {};
      persistRuns();
    }
    save();
    refresh();
    msg.className = "notice success";
    msg.textContent = `Applied: ${next.tasks.length} tasks, ${lib.store.entries.length} saved sets, ${runStore.runs.length} history entries.`;
  } catch (e) {
    msg.className = "notice error";
    msg.textContent = "Not applied: " + e.message;
  }
}

/* ---------- wiring ---------- */
/*
 * Only these bindings get a click target. Row-level actions (select / bulk toggle) must keep
 * working, so binding the whole name span is wrong: the .devEdit button carries the binding.
 */
const CLICK_BINDS = new Set(["task.est", "task.name", "app.totalAccum"]);

/* Dev mode is re-checked on click, so turning it off in Settings needs no reload. */
export function initInspector() {
  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-bind]");
    if (!el || !devMode()) return;
    if (!CLICK_BINDS.has(el.dataset.bind)) return;
    // Never hijack clicks on row action buttons.
    if (e.target.closest("button[data-act]")) return;
    e.stopPropagation();
    e.preventDefault();
    if (editor && editor.el === el) return;
    openEditor(el, el.dataset.bind);
  }, true);

  document.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches("[data-bind]") && !e.target.matches("input")) {
      e.preventDefault();
      e.stopPropagation();
      openEditor(e.target, e.target.dataset.bind);
    }
  }, true);

  const apply = $("#devJsonApply");
  if (apply) apply.onclick = applyDevJson;
  const close = $("#devJsonClose");
  if (close) close.onclick = () => $("#devJsonDlg").close();
  const open = $("#devJsonReload");
  if (open) open.onclick = openDevJson;
}
