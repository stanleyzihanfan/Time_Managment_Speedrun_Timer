// Timer controls and per-task actions (select, finish, add/edit, delete, reset).
import { $ } from "../core/dom.js";
import { state, blank, replaceState, selTask, findTask, commit, mutate, save } from "../core/state.js";
import { view, resetBulk } from "../core/view.js";
import { live } from "../core/time.js";
import { now, uid } from "../core/util.js";
import { nameTaken } from "../core/names.js";
import { snapshotRun, renameInHistory } from "../core/runs.js";
import { SAVE_REASONS } from "../core/reasons.js";
import { ask, choose } from "../ui/dialogs.js";
import { toast } from "../ui/toast.js";
import { setDraftTags, getDraftTags, flushPendingTag } from "./tags.js";
import { toggleBulkId } from "./bulk.js";
import {
  ensureSavedBeforeDestructive, promptSaveCurrentSet, taskInLibrary, saveTaskToLibrary,
  sendTaskToLibrary, removeTaskFromLibrary, exchangeTaskWith,
} from "./library.js";
import { render, wireTaskDrag } from "../ui/render.js";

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

function openTaskMenu(id, opener) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  menuTaskId = id;
  menuOpener = opener;
  $("#taskMenuName").textContent = t.name;
  $("#taskMenuList").innerHTML = menuItems(t).map((it) => it.sep
    ? '<div class="tmSep" role="separator"></div>'
    : `<button type="button" role="menuitem" data-menu-act="${it.act}"${it.danger ? ' class="danger"' : ""}>${it.icon}<span>${it.label}</span></button>`).join("");
  opener.setAttribute("aria-expanded", "true");
  positionMenu(opener);
  const el = $("#taskMenu");
  if (el.showPopover) { if (!el.matches(":popover-open")) el.showPopover(); } else el.hidden = false;
  el.querySelector("[role='menuitem']")?.focus({ preventScroll: true });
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

function closeTaskMenu() {
  const el = $("#taskMenu");
  if (el.matches(":popover-open")) el.hidePopover();
  else el.hidden = true;
  if (menuOpener) menuOpener.setAttribute("aria-expanded", "false");
  menuOpener = null;
  menuTaskId = null;
}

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
  // A popover is light-dismissed when you click outside; hide our state with it.
  el.addEventListener("toggle", (e) => { if (e.newState === "closed") { menuOpener?.setAttribute("aria-expanded", "false"); menuOpener = null; menuTaskId = null; } });
  document.addEventListener("click", (e) => {
    if (!menuTaskId || e.target.closest("#taskMenu") || e.target.closest("[data-act='more']")) return;
    closeTaskMenu();
  });
  window.addEventListener("resize", () => { if (menuTaskId && menuOpener) positionMenu(menuOpener); });
}
