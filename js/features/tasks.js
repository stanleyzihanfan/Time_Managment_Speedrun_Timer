// Timer controls and per-task actions (select, finish, add/edit, delete, reset).
import { $ } from "../core/dom.js";
import { state, blank, replaceState, selTask, findTask, commit, mutate, save, nameKeyOf } from "../core/state.js";
import { view, resetBulk, refresh } from "../core/view.js";
import { live, fmtLong } from "../core/time.js";
import { now, uid, esc } from "../core/util.js";
import { nameTaken } from "../core/names.js";
import { snapshotRun, renameInHistory, addPoint, currentStretch, store as runStore, persistRuns, LIVE_ID } from "../core/runs.js";
import { SAVE_REASONS } from "../core/reasons.js";
import { ask, choose } from "../ui/dialogs.js";
import { toast } from "../ui/toast.js";
import { setDraftTags, getDraftTags, flushPendingTag } from "./tags.js";
import { buildTagEditor, tagsInUse } from "../ui/tagEditor.js";
import { toggleBulkId } from "./bulk.js";
import {
  ensureSavedBeforeDestructive, promptSaveCurrentSet, taskInLibrary, saveTaskToLibrary,
  sendTaskToLibrary, removeTaskFromLibrary, exchangeTaskWith, libEntries,
} from "./library.js";
import { render, wireTaskDrag } from "../ui/render.js";
import { drawSoon } from "../core/ticker.js";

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
  // Starting or pausing is the one moment a user watches for: show it at the next tenth.
  drawSoon();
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
  // Renaming never rewrites points already recorded: an alias keeps the series together
  // (see core/aliases.js), so history stays an honest record of the spelling on that day.
  if (oldName && oldName !== name) {
    const n = renameInHistory(oldName, name);
    if (n > 0) toast(`Renamed. Earlier entries recorded as "${oldName}" stay in this task's series.`, { type: "success" });
  }
}

/* ---------- Per-task actions ---------- */
/*
 * Deleting a task is the one destructive action that drops it from your plan for good - and it is
 * usually a routine click at the END of a run, when the rows you left unfiled are the ones you
 * improvised. So ask before it goes, exactly like Reset run does:
 *
 *   Save to library first (primary) / Delete without saving / Cancel (danger)
 *
 * Tasks that are already in a saved set are refreshed there first, so the set holds them as they
 * stand now. When every task is already filed, nothing can be lost and the plain yes/no is asked.
 * Resolves true only when the delete may go ahead.
 */
export async function confirmTaskDelete(tasks) {
  const list = (tasks || []).map((t) => (t && t.id ? findTask(t.id) : null)).filter(Boolean);
  if (!list.length) return false;
  const unfiled = list.filter((t) => !taskInLibrary(t));
  const many = list.length > 1;
  const head = many ? `Delete ${list.length} tasks?` : `Delete "${list[0].name}"?`;
  if (!unfiled.length) return ask(head, "Delete");
  const saveBtn = unfiled.length === 1 ? "Save to library first" : `Save ${unfiled.length} tasks to library first`;
  const choice = await choose(
    `${head} ${many ? `${unfiled.length} of them are` : "It is"} not saved to the library yet. Save ${unfiled.length === 1 ? "it" : "them"} to a set first?`,
    [
      { id: "save", label: saveBtn, primary: true },
      { id: "skip", label: "Delete without saving" },
      { id: "cancel", label: "Cancel", danger: true },
    ]
  );
  if (choice === "cancel" || choice === null) return false;
  if (choice !== "save") return true;
  if (!(await saveTasksBeforeDelete(list))) return false; // cancelled the name prompt -> the tasks stay
  return true;
}

/* File the rows being deleted. Files that are already in a set are simply refreshed in place. */
async function saveTasksBeforeDelete(list) {
  const unfiled = list.filter((t) => !taskInLibrary(t));
  for (const t of list) if (taskInLibrary(t)) saveTaskToLibrary(t);
  if (!unfiled.length) return true;
  /*
   * One unfiled row keeps the book button's own behaviour (its set, or the picker when sets exist);
   * several rows are saved together as one named set, which is the shape a run usually has.
   */
  if (unfiled.length === 1) return !!(await saveTaskToLibrary(unfiled[0]));
  const entry = await promptSaveCurrentSet({ presetName: `Deleted ${new Date().toLocaleDateString()}`, tasks: unfiled });
  if (!entry) return false;
  toast(`Saved ${unfiled.length} tasks to "${entry.name}".`, { type: "success" });
  return true;
}

/* The row menu's Delete, and the multi-select bar's Delete, both come through here. */
async function deleteTask(id) {
  const t = findTask(id);
  if (!t) return;
  const name = t.name;
  if (!(await confirmTaskDelete([t]))) return;
  deleteTasks([id]);
  toast(`Deleted "${name}".`, { type: "success" });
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

/* Toggle whether a task counts towards the plan. History is a separate flag (logHistory):
   an inactive task keeps tracking time and still records its splits. */
function toggleActive(id) {
  const t = findTask(id);
  if (!t) return;
  mutate(() => { t.active = t.active === false; });
}

/*
 * Zero the time on one task. Before anything is thrown away it offers to keep the time as a data
 * point in history, which is optional: Reset only / Keep this time / Cancel. A task that is not in
 * a saved set is offered "Save to library first" once more on the way to keeping its time, so a
 * kept point always has a set to belong to. Undo (on the toast) puts the time back and drops the
 * point again.
 */
async function resetTaskTime(id) {
  const t = findTask(id);
  if (!t) return;
  if (live(t) <= 0) { toast(`"${t.name}" is already at 0:00.`); return; }
  const choice = await choose(
    `Reset the time on "${t.name}" (${fmtLong(live(t))})?`,
    [
      { id: "keep", label: "Keep this time as a data point", primary: true },
      { id: "reset", label: "Reset only" },
      { id: "cancel", label: "Cancel", danger: true },
    ]
  );
  if (choice !== "keep" && choice !== "reset") return;
  let kept = null;
  if (choice === "keep") {
    const here = findTask(id);
    if (!here) return;
    kept = await preparePointFor(here);
    if (kept === false) return; // asked to save it first and cancelled: the time stays put
  }
  applyTaskReset(id, { keep: choice === "keep", prep: kept });
}

/* The amount a kept point should hold: now, with this segment folded in, and done if finished. */
const timedNow = (t) => ({ elapsed: live(t), est: t.est, done: !!t.done, tags: t.tags.map((g) => ({ ...g })) });

function applyTaskReset(id, { keep = false, prep = null } = {}) {
  const t = findTask(id);
  if (!t) return;
  const name = t.name;
  const wasDone = !!t.done;
  let prev = 0;
  // The point is taken after the segment is folded in, so the reset never costs the last stretch:
  // what is stored is exactly what the reset is about to wipe.
  let point = null;
  let refused = null;
  mutate(() => {
    const x = findTask(id);
    if (keep) {
      const res = addPoint({
        taskId: id,
        name,
        ...timedNow(x),
        at: now(),
        // LIVE_ID is the run in progress: it gets an id of its own when the next snapshot records
        // it, so this is where it will be found (see runs.js: LIVE_ID -> the run folded after).
        runId: (prep && prep.runId) || "",
        reason: "reset time",
      });
      if (res.error) refused = res.error; else point = res.entry;
    }
    prev = x.elapsed;
    x.elapsed = 0;
    x.done = false;
  });
  toast(
    point
      ? `Reset time on "${name}". Kept ${fmtLong(point.total)} as a data point${point.runId ? " in its run's history" : ""}.`
      : refused
        ? `Reset time on "${name}". It was not kept: ${refused}`
        : `Reset time on "${name}".`,
    {
      type: point || refused ? "info" : "success",
      action: {
        label: "Undo",
        run: () => {
          if (point) {
            const i = runStore.runs.indexOf(point);
            if (i >= 0) { runStore.runs.splice(i, 1); persistRuns(); }
          }
          mutate(() => { const x = findTask(id); if (x) { x.elapsed += prev; x.done = wasDone; } });
          refresh();
        },
      },
    }
  );
}

/*
 * What a kept point needs before it can be stored: tags and the run it belongs to. Returns the
 * run id to record ("" when there is none), or false when the user asked to save the task first
 * and then cancelled. Throws nothing: a missing set is a question, not an error.
 */
async function preparePointFor(t) {
  const prefs = (await pointPrefs(t)) || defaultPointPrefs(t);
  const out = { tags: prefs.tags, runId: prefs.runId };
  if (!taskInLibrary(t)) {
    const saveIt = await choose(
      `"${t.name}" is not in a saved set yet. Save it to the library before its time is kept as a data point?`,
      [
        { id: "save", label: "Save to library first", primary: true },
        { id: "skip", label: "Keep it without a set" },
        { id: "cancel", label: "Cancel", danger: true },
      ]
    );
    if (saveIt === "cancel" || saveIt === null) return false;
    if (saveIt === "save") {
      const saved = await saveTaskToLibrary(findTask(t.id) || t);
      if (!saved) return false;
    }
  }
  return out;
}

/* ---------- "Keep this time": options ---------- */
let pointActions = null; // the open dialog's tag editor, so submitting can read it back
let pointFormSubmit = null;
let pointShow = null;      // shows the dialog (or re-runs it once a close in progress finishes)

/* The defaults for re-opening the dialog: the task's live values and its run, if any. */
function defaultPointPrefs(t) {
  const key = nameKeyOf(t);
  const entry = libEntries().find((e) => e.tasks.some((bp) => nameKeyOf(bp) === key));
  const bp = entry && entry.tasks.find((x) => nameKeyOf(x) === key);
  return { tags: bp ? bp.tags.map((g) => ({ ...g })) : t.tags.map((g) => ({ ...g })), runId: stretchRunId() || "" };
}

/* The in-progress run the point would come from (empty when nothing has been tracked yet). */
const stretchRunId = () => (currentStretch() ? LIVE_ID : "");

/* Ask about tags and the run link before keeping a time. Resolves the choice, or null. */
function pointPrefs(t) {
  return new Promise((res) => {
    /* Opens the dialog, unless one is still closing: then the close finishes and re-asks. */
    const show = () => { if (!dlg.open && !answered) dlg.showModal(); };
    const dlg = $("#pointDlg");
    const runSel = $("#pointRun");
    const run = currentStretch();
    runSel.innerHTML =
      `<option value="">No run (a point on its own)</option>` +
      (run ? `<option value="${LIVE_ID}" selected>This run${run.startedAt ? ` (since ${new Date(run.startedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })})` : ""}</option>` : "");
    runSel.disabled = !run;
    $("#pointNote").textContent = taskInLibrary(t)
      ? `"${t.name}" is in a saved set.`
      : `"${t.name}" is not in a saved set yet: you will be asked whether to save it first.`;
    const initial = defaultPointPrefs(t);
    pointActions = buildTagEditor($("#pointTags"), {
      tags: initial.tags,
      suggest: () => tagsInUse(state.tasks, libEntries()),
      label: "Tags for this point",
    });
    let answered = false;
    const done = (v) => {
      if (answered) return;
      answered = true;
      pointActions = null;
      if (dlg.open) dlg.close();
      res(v);
    };
    /*
     * Its own submit handler, not the form's: `onsubmit` is one property, and two dialogs of this
     * shape (the task form, a set's form) already use theirs. A listener here leaves them alone -
     * and neither of them submits while this dialog is the only one open.
     */
    const form = $("#pointForm");
    form.onsubmit = null;
    if (pointFormSubmit) form.removeEventListener("submit", pointFormSubmit);
    pointFormSubmit = (e) => {
      e.preventDefault();
      /*
       * A tag typed but not confirmed still counts: before reading the list, press the editor's
       * own "Add tag" when the box has something in it. (features/tags.js keeps that rule for the
       * task dialog; the shared widget takes the value straight from the input.)
       */
      const box = $("#pointTags");
      const input = box.querySelector(".tagName");
      if (input && input.value.trim()) box.querySelector(".tagAdd").click();
      done({ tags: pointActions ? pointActions.get() : [], runId: runSel.value || "" });
    };
    form.addEventListener("submit", pointFormSubmit);
    /*
     * The dialog may already be showing: a cancelled "Reset time" question leaves it open for the
     * browser's own closing frames, and asking again inside those frames would call showModal() on
     * an open dialog, which throws - and the throw would skip the question for good. Wait for the
     * close it is still finishing.
     */
    pointShow = show;
    $("#pointCancel").onclick = () => done(null);
    if (dlg.open) return;
    dlg.onclose = () => {
      done(null);
      // Re-asked while the last close was finishing: now it is closed, so show it.
      const again = pointShow;
      pointShow = null;
      if (again && again !== show) again();
    };
    show();
  });
}

const escapeAttr = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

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
      else if (act === "lib") toggleTaskLibrary(id);
      else if (act === "more") openTaskMenu(id, btn);
      return;
    }
    if (!id) { if (state.selectedId) select(state.selectedId); return; } // Off-Track = deselect
    select(id);
  });
  initTaskMenu();
  wireTaskDrag($("#splits"));

  $("#splits").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("li.split")) {
      e.preventDefault();
      e.target.click();
    }
  });
}

/* ---------- per-task action menu ---------- */
const ICONS = {
  edit: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M14 6l4 4" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>',
  reset: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M4 12a8 8 0 1 0 3-6.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M4 4v5h5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  count: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8.5 12.2l2.4 2.3 4.6-5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  reopen: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M5 12a7 7 0 1 1 2.5 5.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M12 8v4l3 2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  del: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M5 7h14M9 7V5h6v2M7 7l1 13h8l1-13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  folder: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5v-10Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
  out: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M15 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19H15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M12 12h8m-3-3 3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  swap: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M4 8h13m-3-3 3 3-3 3M20 16H7m3 3-3-3 3-3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

let menuTaskId = null;
let menuOpener = null;
let menuJustOpened = false;

function menuItems(t) {
  const items = [];
  if (t.done) items.push({ act: "reopen", label: "Reopen", icon: ICONS.reopen });
  items.push({ act: "edit", label: "Edit…", icon: ICONS.edit });
  items.push({ act: "act", label: t.active === false ? "Count in plan" : "Don't count in plan", icon: ICONS.count });
  items.push({ act: "reset", label: "Reset time", icon: ICONS.reset });
  items.push({ sep: true });
  if (taskInLibrary(t)) {
    items.push({ act: "set", label: "Move to another set…", icon: ICONS.folder });
    items.push({ act: "unset", label: "Remove from its set", icon: ICONS.out });
  } else {
    items.push({ act: "set", label: "Add to a set…", icon: ICONS.folder });
  }
  items.push({ act: "exchange", label: "Exchange with…", icon: ICONS.swap });
  items.push({ sep: true });
  items.push({ act: "del", label: "Delete task", icon: ICONS.del, danger: true });
  return items;
}

/* Is the menu on screen? (A list row's button comes before its menu in document order, so `el`
   is a stable handle on the popover for every row.) */
const menuOpen = () => { const el = $("#taskMenu"); return !!(el && (el.matches(":popover-open") || !el.hidden)); };

function openTaskMenu(id, opener) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  const el = $("#taskMenu");
  // Already showing this task's menu: a second press on the same button means "close".
  if (menuTaskId === id && menuOpener === opener && menuOpen()) { closeTaskMenu(); return; }
  // A menu that is labelled open but is not, or one left over from a row that has been redrawn,
  // would make the next press a silent no-op - the "it stops working after one click" report.
  // Start from a known-closed menu, whatever state the DOM was left in.
  resetMenuState();
  menuTaskId = id;
  menuOpener = opener;
  $("#taskMenuName").textContent = t.name;
  $("#taskMenuList").innerHTML = menuItems(t).map((it) => it.sep
    ? '<div class="tmSep" role="separator"></div>'
    : `<button type="button" role="menuitem" data-menu-act="${it.act}"${it.danger ? ' class="danger"' : ""}>${it.icon}<span>${it.label}</span></button>`).join("");
  opener.setAttribute("aria-expanded", "true");
  positionMenu(opener);
  if (el.showPopover) el.showPopover();
  else el.hidden = false;
  /*
   * Moving focus to the first item opens the menu to the keyboard straight away - but it also
   * fires a blur, and a blur is exactly what a resumed window reports when it comes back. Do not
   * take a blur in the first moment after opening for "the user went somewhere else".
   */
  menuJustOpened = true;
  setTimeout(() => { menuJustOpened = false; }, 250);
  el.querySelector("[role='menuitem']")?.focus({ preventScroll: true });
}

/* Hide the popover and forget the menu's state, whatever half of them was left in place. */
function resetMenuState() {
  const el = $("#taskMenu");
  try { if (el.matches(":popover-open")) el.hidePopover(); } catch {}
  el.hidden = true; // the fallback for browsers without popovers
  el.style.left = "";
  el.style.top = "";
  el.style.visibility = "";
  if (menuOpener) menuOpener.setAttribute("aria-expanded", "false");
  menuOpener = null;
  menuTaskId = null;
}

/* Anchor under the button, nudged back inside the window on narrow screens. */
function positionMenu(opener) {
  const el = $("#taskMenu");
  const r = opener.getBoundingClientRect();
  el.style.visibility = "hidden";
  el.style.left = "0px";
  el.style.top = "0px";
  const w = el.offsetWidth || 200;
  const left = Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8);
  const below = r.bottom + 6;
  const h = el.offsetHeight || 220;
  const top = below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 6) : below;
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  el.style.visibility = "";
}

function closeTaskMenu() { resetMenuState(); }

/*
 * The row's book button. A task that is not saved goes into a set (no questions asked when there
 * is no set to choose from); a task that is saved opens its set picker, where it can be moved to
 * another set, refreshed, or taken out - never silently deleted from the library.
 */
function toggleTaskLibrary(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  const dlg = $("#sendDlg");
  const wasOpen = !!(dlg && dlg.open);
  sendTaskToLibrary(t);
  /*
   * Only repaint when the answer was "done". Saving repaints on its own (the library listener),
   * and repainting here would swap the row list out from under the press that is still being
   * dispatched: the browser then retargets the click and the dialog that just opened is fed a
   * click meant for the row. When a dialog is up, the question is still open, so nothing to do.
   */
  if (dlg && dlg.open && !wasOpen) return;
  render();
}

/* Row menu "Add to a set…" / "Move to another set…". */
function openSetControl(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (t) sendTaskToLibrary(t);
}

function initTaskMenu() {
  const el = $("#taskMenu");
  el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-menu-act]");
    if (!b || !menuTaskId) return;
    const id = menuTaskId, act = b.dataset.menuAct;
    closeTaskMenu();
    if (act === "edit") openTaskDlg(id);
    else if (act === "del") deleteTask(id);
    else if (act === "reopen") reopenTask(id);
    else if (act === "reset") resetTaskTime(id);
    else if (act === "act") toggleActive(id);
    else if (act === "set") openSetControl(id);
    else if (act === "unset") {
      const t = state.tasks.find((x) => x.id === id);
      if (t) removeTaskFromLibrary(t);
    } else if (act === "exchange") {
      const t = state.tasks.find((x) => x.id === id);
      if (t) exchangeTaskWith(t);
    }
  });
  // Escape, moving focus away, or tapping elsewhere all close it.
  el.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); closeTaskMenu(); menuOpener?.focus(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const list = [...el.querySelectorAll("[role='menuitem']")];
    const i = list.indexOf(document.activeElement);
    list[(i + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]?.focus();
  });
  /*
   * Light dismiss. Browsers fire "toggle" when a popover closes on its own (Escape, a press
   * elsewhere), but not every path reports it - a press on a row's own ... button, a press
   * inside a closed dialog, a page restored from a freeze - so our state is also cleared by the
   * same document listeners below. Clearing twice is harmless; failing to clear is what left the
   * button looking broken on the next press.
   */
  el.addEventListener("toggle", (e) => { if (e.newState === "closed") resetMenuState(); });
  document.addEventListener("pointerdown", (e) => {
    if (!menuOpen()) return;
    if (e.target.closest("#taskMenu") || e.target.closest("[data-act='more']")) return;
    closeTaskMenu();
  }, true);
  document.addEventListener("click", (e) => {
    if (!menuOpen()) return;
    if (e.target.closest("#taskMenu")) return;
    // A press on a ... button is either the opener's (handled by the row, which toggles it) or
    // another row's (the row opens its own).
    if (e.target.closest("[data-act='more']")) return;
    closeTaskMenu();
  });
  // Anything that takes the window away closes it too, so it is never left open invisibly.
  window.addEventListener("blur", () => { if (menuOpen() && !menuJustOpened) closeTaskMenu(); });
  document.addEventListener("visibilitychange", () => { if (document.hidden && menuOpen()) closeTaskMenu(); });
  window.addEventListener("resize", () => { if (menuTaskId && menuOpener && menuOpen()) positionMenu(menuOpener); });
}
