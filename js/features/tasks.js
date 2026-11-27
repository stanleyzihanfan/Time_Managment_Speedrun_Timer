// Timer controls and per-task actions (select, finish, add/edit, delete, reset).
import { $ } from "../core/dom.js";
import { state, blank, replaceState, selTask, findTask, commit, mutate, save } from "../core/state.js";
import { view, resetBulk } from "../core/view.js";
import { live } from "../core/time.js";
import { now, uid } from "../core/util.js";
import { nameTaken } from "../core/names.js";
import { snapshotRun, renameInHistory } from "../core/runs.js";
import { SAVE_REASONS } from "../core/reasons.js";
import { ask } from "../ui/dialogs.js";
import { toast } from "../ui/toast.js";
import { setDraftTags, getDraftTags, flushPendingTag } from "./tags.js";
import { toggleBulkId } from "./bulk.js";
import { ensureSavedBeforeDestructive } from "./library.js";

let editingId = null;

export function toggleRun() {
  // Browsers fire dblclick after the second click, and a queued second "Start" press arrives
  // before the redraw disables nothing - so the same button can be hit twice in one burst.
  // Starting a run is a boundary; starting it twice must not record it twice.
  if (!state.running && state.totalAccum === 0) snapshotRun(SAVE_REASONS.start);
  commit();
  state.running = !state.running;
  if (state.running) state.segStart = now();
  save();
}

function select(id) {
  mutate(() => {
    const t = findTask(id);
    if (t && t.done) return;
    state.selectedId = state.selectedId === id ? null : id;
  });
}

export function finish() {
  const t = selTask();
  if (!t) return;
  mutate(() => {
    t.done = true;
    state.selectedId = null;
  });
}

/* ---------- Add / edit dialog ---------- */
export function openTaskDlg(id) {
  editingId = id || null;
  const t = findTask(id);
  $("#taskDlgTitle").textContent = t ? "Edit task" : "Add task";
  $("#taskName").value = t ? t.name : "";
  $("#taskName").setCustomValidity("");
  $("#nameHint").hidden = true;
  $("#taskEst").value = t ? +(t.est / 60000).toFixed(2) : 25;
  $("#taskActive").checked = t ? t.active !== false : true;
  $("#taskLog").checked = t ? t.logHistory !== false : true;
  setDraftTags(t ? t.tags : []);
  $("#taskDlg").showModal();
  $("#taskName").focus();
  $("#taskName").select();
}

/* Live duplicate check while typing (case- and whitespace-insensitive). */
function checkName() {
  const el = $("#taskName");
  const v = el.value.trim();
  const taken = !!v && nameTaken(state.tasks, v, editingId);
  el.setCustomValidity(taken ? `A task named "${v}" already exists.` : "");
  $("#nameHint").textContent = taken ? `"${v}" is already in the list. Names must be unique.` : "";
  $("#nameHint").hidden = !taken;
  return !taken;
}

function submitTask(e) {
  e.preventDefault();
  const name = $("#taskName").value.trim().slice(0, 80);
  const est = Math.max(0, parseFloat($("#taskEst").value) || 0) * 60000;
  if (!name) return;
  if (!checkName()) { toast("That name is already used by another task.", { type: "error" }); return; }
  flushPendingTag();
  const tags = getDraftTags();
  const active = $("#taskActive").checked;
  const logHistory = $("#taskLog").checked;
  const t = findTask(editingId);
  const oldName = t ? t.name : null;
  mutate(() => {
    const x = findTask(editingId);
    if (x) { x.name = name; x.est = est; x.tags = tags; x.active = active; x.logHistory = logHistory; }
    else state.tasks.push({ id: uid(), name, est, elapsed: 0, done: false, tags, created: now(), active, logHistory });
  });
  $("#taskDlg").close();
  // Renaming must carry history with it: the series stays with the task.
  if (oldName && oldName !== name) {
    const n = renameInHistory(oldName, name);
    if (n > 0) toast(`Renamed. Updated ${n} history entr${n === 1 ? "y" : "ies"} too.`, { type: "success" });
  }
}

/* ---------- Per-task actions ---------- */
async function deleteTask(id) {
  const t = findTask(id);
  if (!t || !(await ask(`Delete "${t.name}"?`, "Delete"))) return;
  deleteTasks([id]);
}

/* Delete any number of tasks as one history-consistent step. */
export function deleteTasks(ids) {
  snapshotRun(SAVE_REASONS.delete);
  mutate(() => {
    const set = new Set(ids);
    state.tasks = state.tasks.filter((x) => !set.has(x.id));
    if (set.has(state.selectedId)) state.selectedId = null;
  });
}

function reopenTask(id) {
  mutate(() => {
    const t = findTask(id);
    if (t) t.done = false;
  });
}

/* Toggle whether a task counts towards the plan (and history). */
function toggleActive(id) {
  const t = findTask(id);
  if (!t) return;
  mutate(() => { t.active = t.active === false; });
}

/* Zero the time on one task. Shows an Undo toast. */
function resetTaskTime(id) {
  const t = findTask(id);
  if (!t) return;
  if (live(t) <= 0) { toast(`"${t.name}" is already at 0:00.`); return; }
  const name = t.name;
  let prev = 0;
  mutate(() => {
    const x = findTask(id);
    prev = x.elapsed;
    x.elapsed = 0;
  });
  toast(`Reset time on "${name}".`, {
    type: "success",
    action: { label: "Undo", run: () => mutate(() => { const x = findTask(id); if (x) x.elapsed += prev; }) },
  });
}

/* Reset run: delete every split and clear all times. */
async function resetRun() {
  if (!(await ensureSavedBeforeDestructive("Reset the run? This deletes all splits and clears every time."))) return;
  resetBulk();
  replaceState(blank());
  save();
}

/* Reset times: keep the tasks, zero every split and the main timer. */
async function resetTimes() {
  if (!(await ensureSavedBeforeDestructive("Reset the main timer and the time on every split? Your tasks stay."))) return;
  mutate(() => {
    state.tasks.forEach((t) => { t.elapsed = 0; t.done = false; });
    state.offTrack = 0;
    state.totalAccum = 0;
    state.running = false;
    // A reset starts a fresh run, so drop the selection: otherwise the old selected task
    // swallows the next run's time while it still looks "off" in the list.
    state.selectedId = null;
  });
}

export function initTasks() {
  $("#runBtn").onclick = toggleRun;
  $("#finishBtn").onclick = finish;
  $("#addBtn").onclick = () => openTaskDlg(null);
  $("#taskForm").onsubmit = submitTask;
  $("#taskCancel").onclick = () => $("#taskDlg").close();
  $("#taskName").addEventListener("input", checkName);
  $("#resetRunBtn").onclick = resetRun;
  $("#resetTimesBtn").onclick = resetTimes;

  $("#splits").addEventListener("click", (e) => {
    const li = e.target.closest("li.split");
    if (!li) return;
    const btn = e.target.closest("button[data-act]");
    const id = li.dataset.id;
    if (view.bulk) {
      if (id) toggleBulkId(id, { shiftKey: e.shiftKey });
      return;
    }
    if (btn) {
      const act = btn.dataset.act;
      if (act === "edit") openTaskDlg(id);
      else if (act === "del") deleteTask(id);
      else if (act === "reopen") reopenTask(id);
      else if (act === "reset") resetTaskTime(id);
      else if (act === "act") toggleActive(id);
      return;
    }
    if (!id) { if (state.selectedId) select(state.selectedId); return; } // Off-Track = deselect
    select(id);
  });
  $("#splits").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("li.split")) {
      e.preventDefault();
      e.target.click();
    }
  });
}
