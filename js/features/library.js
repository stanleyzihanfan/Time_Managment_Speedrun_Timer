// The Library dialog: saved sets are folders now. Save the current run (or a selection) as a set,
// open a set to see and edit each task inside it, move tasks between sets, exchange them, or take
// a task out. A set can be empty, and a set carries tags of its own.
//
//   #libraryDlg    the list of sets (a folder row each; one can be opened inline)
//   #setViewDlg    one set's contents - standalone, or re-parented into the library dialog so
//                  both are one dialog and two modals never stack
//   #sendDlg       "put this task in a set", opened from a task row on the main screen
//   #setDlg        name + tags of a set
//
// All the store work lives in core/library.js; this module only decides what to show and wires it.
import { $ } from "../core/dom.js";
import { state, mutate, save } from "../core/state.js";
import { view, bulkSel, resetBulk, refresh } from "../core/view.js";
import { fmtLong } from "../core/time.js";
import { nameKey, nameTaken } from "../core/names.js";
import { snapshotRun } from "../core/runs.js";
import { SAVE_REASONS } from "../core/reasons.js";
import { tagKey } from "../core/tagdata.js";
import { esc } from "../core/util.js";
import * as lib from "../core/library.js";
// core/library.js exports its data as `store`; `lib` is the whole namespace, so the entries are
// reached through lib.store - kept in one place so no caller writes `lib.store` by accident.
const entries = () => lib.store.entries;
import { ask, choose, askText, picker } from "../ui/dialogs.js";
import { toast } from "../ui/toast.js";
import { makeTagEditor, tagsInUse } from "../ui/tagEditor.js";
import { parseDuration } from "../ui/duration.js";
import { tagChip } from "./tags.js";
import { visibleTasks } from "./listbar.js";

/* The MIME type a task row carries while it is dragged onto a set. */
export const TASK_DRAG_TYPE = "application/x-timer-task";

/* Snapshot a task into a blueprint (name / id / est / tags only - never elapsed or done). */
const blueprintOf = lib.blueprintOf;

/* Tasks to save: the bulk selection when one exists, otherwise everything shown. */
export function tasksToSave() {
  if (view.bulk && bulkSel.size) return state.tasks.filter((t) => bulkSel.has(t.id));
  return visibleTasks().length ? visibleTasks() : state.tasks;
}

/* Every tag known to the app: tasks and sets (for the "existing tags" suggestions). */
const tagPool = () => tagsInUse(state.tasks, entries());

/* The library as it stands right now, for callers outside this module that need to look a task
   up by name without importing the store themselves. */
export const libEntries = () => entries();

/*
 * "Save current set" from the toolbar/library dialog. Returns the new entry or null.
 * `tasks` saves exactly those rows instead of "the selection, or everything shown" - the delete
 * prompt files the rows about to be deleted through it, so only those end up in the set.
 */
export async function promptSaveCurrentSet({ presetName, tasks: only = null } = {}) {
  const tasks = only && only.length ? only : tasksToSave();
  if (!tasks.length) { toast("There are no tasks to save yet."); return null; }
  const suggestion = presetName || (view.bulk && bulkSel.size ? `Selected ${tasks.length} tasks` : `Set of ${tasks.length}`);
  const name = await askText(`Name for this set of ${tasks.length} task${tasks.length === 1 ? "" : "s"}`, { value: suggestion, ok: "Save set" });
  if (!name) return null;
  try {
    const entry = lib.saveEntry({ name, tasks: tasks.map(blueprintOf) });
    view.libOpen.add(entry.id);
    toast(`Saved "${entry.name}" to the library.`, { type: "success" });
    afterLibraryChange();
    return entry;
  } catch (e) {
    toast(e.message, { type: "error" });
    return null;
  }
}

/*
 * Offer to keep the run before something destroys it (reset run / load / reset times).
 * Resolves true to continue with the destructive action, false to cancel.
 * The run is folded into history here, exactly once, so a reset can never take history with it.
 */
export async function ensureSavedBeforeDestructive(msg) {
  const choice = await choose(msg, [
    { id: "save", label: "Save to library first", primary: true },
    { id: "skip", label: "Don't save" },
    { id: "cancel", label: "Cancel", danger: true },
  ]);
  if (choice === "cancel" || choice === null) return false;
  if (choice === "save") {
    const entry = await promptSaveCurrentSet({ presetName: `Run ${new Date().toLocaleDateString()}` });
    if (!entry) return false; // cancelled the name prompt -> abort the reset too
  }
  snapshotRun(SAVE_REASONS.resetRun);
  return true;
}

/* ---------- restore ---------- */
async function restore(id, mode) {
  const entry = lib.findEntry(id);
  if (!entry) return;
  if (!entry.tasks.length) { toast(`"${entry.name}" is empty: add tasks to it first.`, "info"); return; }
  if (mode === "current") {
    const missing = entry.tasks.filter((bp) => !state.tasks.some((t) => nameTaken([t], bp.name)));
    if (!missing.length) { toast(`"${entry.name}" is already fully loaded.`, { type: "info" }); return; }
  }
  if (mode === "replace") {
    const ok = await ensureSavedBeforeDestructive(`Load "${entry.name}" and replace everything on the timer?`);
    if (!ok) return;
    snapshotRun(SAVE_REASONS.load);
  } else {
    snapshotRun(SAVE_REASONS.load);
  }

  const res = lib.restoreEntry(entry, { mode });
  resetBulk();
  save();
  refresh();
  const bits = [];
  if (res.created) bits.push(`${res.created} added`);
  if (res.merged) bits.push(`${res.merged} merged`);
  if (res.skipped) bits.push(`${res.skipped} already present`);
  toast(`Loaded "${entry.name}": ${bits.join(", ") || "nothing new"}.`, { type: "success" });
}

/* ---------- the library list ---------- */
export function openLibrary() {
  // A set opened from a task row may already be open: fold it into the library dialog instead of
  // stacking a second modal behind the first, which would look broken.
  const into = view.setViewId && $("#setViewDlg").open ? "library" : "standalone";
  renderLibrary();
  const dlg = $("#libraryDlg");
  if (!dlg.open) dlg.showModal();
  if (view.setViewId) openSetView(view.setViewId, { into });
}

const setTagsHTML = (e) => (e.tags.length ? `<span class="tags">${e.tags.map((g) => tagChip(g)).join("")}</span>` : "");

/* How many members of a set are live on the timer right now. */
function liveSummary(e) {
  const live = new Set(state.tasks.map((t) => nameKey(t.name)));
  return { onTimer: e.tasks.filter((bp) => live.has(nameKey(bp.name))).length };
}

/* One set: a folder row plus, when open, its member tasks. */
function setFolderHTML(e) {
  const open = view.libOpen.has(e.id);
  const n = e.tasks.length;
  const counts = liveSummary(e);
  const names = e.tasks.slice(0, 8).map((t) => esc(t.name)).join(", ") + (n > 8 ? ", …" : "");
  return `<li class="libItem libSet${open ? " open" : ""}" data-id="${e.id}">
    <div class="libHead">
      <button type="button" class="libToggle" data-set-open="${e.id}" aria-expanded="${open}"
        aria-label="${open ? "Collapse" : "Expand"} ${esc(e.name)}" title="${open ? "Collapse" : "Expand"}">
        <span class="caret" aria-hidden="true">${open ? "▾" : "▸"}</span>
        <span class="libName">${esc(e.name)}</span>
      </button>
      <span class="libMeta muted">${n} task${n === 1 ? "" : "s"} · ${fmtLong(lib.totalEst(e))}${
        counts.onTimer ? ` · <span class="libOn">${counts.onTimer} on the timer</span>` : ""}</span>
    </div>
    <div class="libSub">
      ${setTagsHTML(e)}${e.isTemplate ? '<span class="pill small">template</span>' : ""}
      ${n ? `<span class="libTasks muted">${names}</span>` : '<span class="muted small">Empty set</span>'}
    </div>
    ${open ? memberListHTML(e) : ""}
    <div class="libBtns">
      <button type="button" data-lib="load" class="primary"${n ? "" : " disabled"}>Load</button>
      <button type="button" data-lib="append"${n ? "" : " disabled"}>Append</button>
      <button type="button" data-lib="current"${n ? "" : " disabled"}>Fill missing</button>
      <button type="button" data-lib="addTasks">Add tasks…</button>
      <button type="button" data-lib="openSet">Open</button>
      <button type="button" data-lib="edit">Edit set</button>
      <button type="button" data-lib="dup">Duplicate</button>
      <button type="button" data-lib="tpl">${e.isTemplate ? "Untemplate" : "Template"}</button>
      <button type="button" data-lib="del" class="danger">Delete set</button>
    </div>
  </li>`;
}

/* The tasks inside a set: each one can be added to the timer, moved, edited or removed alone. */
function memberListHTML(e) {
  if (!e.tasks.length) {
    return `<div class="libMembers empty"><p class="muted small">This set has no tasks yet. Add some with <b>Add tasks…</b>, or with the ＋ on a task row on the timer.</p></div>`;
  }
  const onTimer = new Set(state.tasks.map((t) => nameKey(t.name)));
  return `<ul class="libMembers">` + e.tasks.map((bp) => {
    const live = onTimer.has(nameKey(bp.name));
    return `<li class="libMember" data-set="${e.id}" data-task="${esc(bp.name)}" draggable="true">
      <span class="lmDrag" aria-hidden="true" title="Drag onto another set to move it">⠿</span>
      <span class="lmName">${esc(bp.name)}${live ? '<span class="badge ok">on timer</span>' : ""}</span>
      <span class="lmMeta muted small">${bp.est ? fmtLong(bp.est) : "no estimate"}</span>
      <span class="lmTags tags">${bp.tags.map((g) => tagChip(g)).join("")}</span>
      <span class="lmBtns">
        <button type="button" data-lm="add" title="${live ? "Refresh this task on the timer with the set's estimate and tags" : "Add just this task to the timer"}">${live ? "Update timer" : "＋ Timer"}</button>
        <button type="button" data-lm="move" title="Move to another set">Move</button>
        <button type="button" data-lm="edit" title="Edit this task inside the set">Edit</button>
        <button type="button" data-lm="remove" class="danger" title="Remove from this set (the set stays)" aria-label="Remove ${esc(bp.name)} from this set">✕</button>
      </span>
    </li>`;
  }).join("") + `</ul>`;
}

export function renderLibrary() {
  const list = lib.searchEntries(view.libQuery);
  const ul = $("#libList");
  ul.innerHTML = list.length
    ? list.map(setFolderHTML).join("")
    : `<li class="muted emptyLib">No saved sets yet. Use <b>Save current set</b> to make one, or <b>New set</b> for an empty folder.</li>`;
  $("#libCount").textContent = `${entries().length} set${entries().length === 1 ? "" : "s"}`;
  const search = $("#libSearch");
  if (search.value !== view.libQuery) search.value = view.libQuery;
  renderSetView();
  if ($("#sendDlg").open) renderSend();
}

/* Any change to the library: repaint the dialogs and the main list (the book button state). */
function afterLibraryChange() {
  if ($("#libraryDlg").open) renderLibrary();
  else renderSetView();
  if ($("#sendDlg").open) renderSend();
  /*
   * Redraw the main list too: the book button on each row says whether the task is in a set.
   * Imported lazily because render.js imports this module back (for that same button). The
   * library is the source of truth for that button, so render() is handed the current entries -
   * during a plain save it is called from state.save(), which snapshotted the library *before*
   * this change and would otherwise draw every row as "not in a set" until the next repaint.
   */
  import("../ui/render.js").then((m) => m.render({ libEntries: entries() }), () => {});
}

/* ---------- actions from the library list ---------- */
function onLibClick(ev) {
  const toggle = ev.target.closest("[data-set-open]");
  if (toggle) {
    const id = toggle.dataset.setOpen;
    if (view.libOpen.has(id)) view.libOpen.delete(id); else view.libOpen.add(id);
    renderLibrary();
    return;
  }
  const mbtn = ev.target.closest("button[data-lm]");
  if (mbtn) {
    const li = mbtn.closest(".libMember");
    return memberAction(li.dataset.set, li.dataset.task, mbtn.dataset.lm);
  }
  const btn = ev.target.closest("button[data-lib]");
  if (!btn || btn.disabled) return;
  // The set view is re-parented into this dialog and keeps buttons with data-lm / data-sv;
  // anything reached from here must belong to a set row of this list.
  const item = btn.closest(".libItem");
  if (!item || !$("#libList").contains(item)) return;
  const id = item.dataset.id;
  const entry = lib.findEntry(id);
  if (!entry) return;
  const act = btn.dataset.lib;

  if (act === "load") return restore(id, "replace");
  if (act === "append") return restore(id, "append");
  if (act === "current") return restore(id, "current");
  if (act === "openSet") {
    view.libOpen.add(id);
    renderLibrary();
    return openSetView(id, { into: "library" });
  }
  if (act === "addTasks") {
    view.libOpen.add(id);
    renderLibrary();
    return openSendDialog(null, { setId: id });
  }
  if (act === "edit") return openSetEditor({ id });
  if (act === "dup") {
    const copy = lib.duplicateEntry(id);
    if (copy) { view.libOpen.add(copy.id); toast(`Duplicated "${entry.name}".`, { type: "success" }); }
    return;
  }
  if (act === "tpl") { lib.setTemplate(id, !entry.isTemplate); return; }
  if (act === "del") return deleteSet(id);
}

async function deleteSet(id) {
  const entry = lib.findEntry(id);
  if (!entry) return;
  const n = entry.tasks.length;
  const msg = n
    ? `Delete the saved set "${entry.name}" and its ${n} task${n === 1 ? "" : "s"}? The tasks on your timer are not affected.`
    : `Delete the empty set "${entry.name}"?`;
  if (!(await ask(msg, "Delete set"))) return;
  lib.deleteEntry(id);
  view.libOpen.delete(id);
  if (view.setViewId === id) closeSetView();
  toast(`Deleted "${entry.name}" from the library.`, { type: "success" });
}

/* ---------- one member task ---------- */
async function memberAction(setId, taskName, act) {
  const entry = lib.findEntry(setId);
  const bp = entry && entry.tasks.find((x) => x.name === taskName);
  if (!entry || !bp) return;
  const live = state.tasks.find((t) => nameKey(t.name) === nameKey(bp.name));

  if (act === "remove") {
    lib.removeMember(setId, taskName);
    toast(`Took "${bp.name}" out of "${entry.name}".`, { type: "success" });
    return;
  }
  if (act === "add") {
    // Just this one task, added (or refreshed) on the timer without touching the rest of the run.
    const res = lib.restoreEntry({ tasks: [bp] }, { mode: "append" });
    save();
    refresh();
    toast(res.created ? `Added "${bp.name}" to the timer.` : `Updated "${bp.name}" on the timer.`, { type: "success" });
    return;
  }
  if (act === "move") {
    const target = await pickSet(bp.name, { except: setId, title: `Move "${bp.name}" to…` });
    if (!target) return;
    lib.addMember(target, live || bp);
    lib.removeMember(setId, taskName);
    toast(`Moved "${bp.name}" to "${lib.findEntry(target).name}".`, { type: "success" });
    return;
  }
  if (act === "edit") return editMember(setId, bp);
}

/* Edit the blueprint inside a set: name, estimate and tags. Renaming also renames the live task
 * when one exists, through the normal rename path, so history stays in one series. */
async function editMember(setId, bp) {
  const entry = lib.findEntry(setId);
  if (!entry) return;
  const name = await askText(`Task name in "${entry.name}"`, { value: bp.name, ok: "Next", max: 80 });
  if (name === null) return;
  const dur = await askText(`Estimate for "${name}" (m:ss, h:mm:ss or a number of minutes)`, {
    value: String(+(bp.est / 60000).toFixed(2)), ok: "Next", max: 20,
  });
  if (dur === null) return;
  const est = parseLoose(dur);
  if (est === null) { toast("Use m:ss, h:mm:ss, '25m' or a number of minutes.", "error"); return; }

  // Which existing tags? (Pre-ticked from this task's own tags.)
  const res = await picker(`Tags for "${name}"`, {
    items: tagPool().map((g) => ({
      id: g.key,
      label: tagChip({ color: g.color, name: g.name }, { alwaysLabel: true }),
      checked: bp.tags.some((t) => tagKey(t) === g.key),
    })),
    ok: "Save task",
  });
  if (res === null) return;
  const tags = pickerTags(res.ids);

  if (nameKey(name) !== nameKey(bp.name) && entry.tasks.some((x) => nameKey(x.name) === nameKey(name))) {
    toast(`"${entry.name}" already has a task called "${name}".`, "error");
    return;
  }
  const liveTask = state.tasks.find((t) => nameKey(t.name) === nameKey(bp.name));
  if (liveTask && liveTask.name !== name) {
    if (nameTaken(state.tasks, name, liveTask.id)) { toast(`"${name}" is already a task on the timer.`, "error"); return; }
    const { renameTaskWithHistory } = await import("../core/bulkops.js");
    const old = liveTask.name;
    renameTaskWithHistory(liveTask, name, mutate);
    toast(`Renamed. Earlier entries recorded as "${old}" stay in that task's series.`, { type: "success" });
  }
  const next = liveTask ? { ...liveTask, name, est, tags } : { ...bp, name, est, tags };
  lib.removeMember(setId, bp.name);
  lib.addMember(setId, next);
  toast(`Updated "${name}" in "${entry.name}".`, { type: "success" });
}

/* "25m", "25" (minutes) or "m:ss" / "h:mm:ss" -> ms. */
function parseLoose(text) {
  const raw = String(text || "").trim();
  if (!raw) return 0;
  const m = raw.match(/^([\d.]+)\s*m(in)?$/i);
  if (m) return Math.round(parseFloat(m[1]) * 60000);
  if (/^\d+(\.\d+)?$/.test(raw)) return Math.round(parseFloat(raw) * 60000);
  return parseDuration(raw, "ms");
}

/* Tag keys from the picker back to tag objects. */
function pickerTags(keys) {
  const pool = tagPool();
  return (keys || []).map((k) => pool.find((g) => g.key === k)).filter(Boolean).map((g) => ({ color: g.color, name: g.name }));
}

/* ---------- set name + tags ---------- */
let setEditor = null;
let editingSetId = null;
let setEditorDone = null;

/* Open the name/tags editor. `onSaved(entry)` runs after a successful save. */
function openSetEditor({ id = null, onSaved = null } = {}) {
  const e = id ? lib.findEntry(id) : null;
  editingSetId = e ? e.id : null;
  setEditorDone = onSaved;
  $("#setDlgTitle").textContent = e ? `Edit set “${e.name}”` : "New set";
  $("#setName").value = e ? e.name : lib.uniqueEntryName("New set", null);
  $("#setHint").textContent = e
    ? `${e.tasks.length} task${e.tasks.length === 1 ? "" : "s"} in this set. The name and tags belong to the set, not to the tasks in it.`
    : "A set can start empty: open it and add tasks to it afterwards.";
  const box = $("#setTagEditor");
  box.innerHTML = "";
  setEditor = makeTagEditor({ tags: e ? e.tags : [], suggest: tagPool, label: "Set tags" });
  box.appendChild(setEditor.el);
  const dlg = $("#setDlg");
  if (!dlg.open) dlg.showModal();
  $("#setName").focus();
  $("#setName").select();
}

function submitSet(ev) {
  ev.preventDefault();
  const name = $("#setName").value.trim().slice(0, 80);
  if (!name) return;
  const tags = setEditor ? setEditor.get() : [];
  const wasEditing = !!editingSetId;
  try {
    let entry;
    if (editingSetId) {
      lib.setEntryName(editingSetId, name);
      lib.setEntryTags(editingSetId, tags);
      entry = lib.findEntry(editingSetId);
    } else {
      entry = lib.createEntry(lib.uniqueEntryName(name, null), tags, { beforeSave: (id) => view.libOpen.add(id) });
    }
    $("#setDlg").close();
    toast(wasEditing ? `Saved “${entry.name}”.` : `Made set “${entry.name}”.`, { type: "success" });
    const done = setEditorDone;
    setEditorDone = null;
    editingSetId = null;
    if (done) done(entry);
  } catch (e) {
    $("#setHint").textContent = e.message;
  }
}

/* ---------- choose a set (Move / Add to…) ---------- */
/*
 * "New set" from anywhere a task is being filed: ask for the name (the task's own name is filled
 * in, ready to accept or retype) and make the set. Returns its id, or null when cancelled. The two
 * callers below keep their own bookkeeping of what was created.
 */
async function askNewSetName(suggestion) {
  const name = await askText("Name for the new set", { value: suggestion, ok: "Create set" });
  if (!name) return null;
  return lib.createEntry(lib.uniqueEntryName(name, null), [], { beforeSave: (id) => view.libOpen.add(id) }).id;
}

let pickedNewSet = null;
async function newSetFor(taskName) {
  pickedNewSet = await askNewSetName(taskName);
  return pickedNewSet;
}

async function pickSet(taskName, { except = null, title = "Add to a set" } = {}) {
  const sets = lib.sortedEntries().filter((e) => e.id !== except);
  const NEW = "__new__";
  const items = [
    ...sets.map((e) => ({
      id: e.id,
      label: esc(e.name),
      sub: `${e.tasks.length} task${e.tasks.length === 1 ? "" : "s"}`,
    })),
    { id: NEW, label: "＋ New set", sub: "you name it next; this task goes into it" },
  ];
  pickedNewSet = null;
  const res = await picker(title, {
    items,
    ok: "Choose",
    min: 1,
    minMsg: "Pick a set.",
    confirm: async (ids) => {
      if (ids[0] !== NEW) return true;
      return await newSetFor(taskName);
    },
  });
  if (!res) return null;
  if (res.ids[0] === NEW) return pickedNewSet;
  return res.ids[0];
}

/* ---------- the one set's dialog ---------- */
/* Open a set's contents. into: "library" re-parents the view into the library dialog body. */
export function openSetView(id, { into = "standalone" } = {}) {
  const entry = lib.findEntry(id);
  if (!entry) return;
  view.setViewId = id;
  view.libOpen.add(id);
  const dlg = $("#setViewDlg");
  const isLib = into === "library" && $("#libraryDlg").open;
  if (isLib) {
    if (dlg.open) dlg.close();
    $("#setViewTitle").innerHTML = `<button type="button" class="anMini" id="setViewBack">← Library</button> <span>${esc(entry.name)}</span>`;
    $("#libraryDlg").querySelector(".dlgBody").appendChild(dlg);
    $("#libraryDlg").classList.add("libInside");
    // The set list stays laid out so nothing behind it moves, but it is inert: a hidden button
    // must never be reachable by a click that was meant for the set view on top of it.
    for (const el of $("#libraryDlg").querySelectorAll(":scope > .dlgBody > .libTop, :scope > .dlgBody > #libList")) el.inert = true;
    dlg.show();
  }
  renderSetView();
  if (!isLib && !dlg.open) dlg.showModal();
}

function closeSetView() {
  const dlg = $("#setViewDlg");
  if (dlg.parentElement !== document.body) document.body.appendChild(dlg);
  $("#libraryDlg").classList.remove("libInside");
  for (const el of $("#libraryDlg").querySelectorAll(".libTop, #libList")) el.inert = false;
  if (dlg.open) dlg.close();
  view.setViewId = null;
  if ($("#libraryDlg").open) renderLibrary();
}

function renderSetView() {
  const body = $("#setViewBody");
  const id = view.setViewId;
  if (!id) { body.innerHTML = ""; return; }
  const e = lib.findEntry(id);
  if (!e) { if ($("#setViewDlg").open) closeSetView(); return; }
  if (!$("#setViewBack")) $("#setViewTitle").textContent = e.name;
  body.innerHTML =
    `<div class="setViewHead">
      <div>
        <h3 class="setViewName">${esc(e.name)}${e.isTemplate ? ' <span class="pill small">template</span>' : ""}</h3>
        <p class="muted small">${e.tasks.length} task${e.tasks.length === 1 ? "" : "s"} · ${fmtLong(lib.totalEst(e))} estimated</p>
      </div>
      <div class="setViewBtns">
        <button type="button" data-sv="edit">Edit set</button>
        <button type="button" data-sv="addTasks">Add tasks…</button>
        <button type="button" data-sv="append">Append to timer</button>
        <button type="button" data-sv="load" class="primary"${e.tasks.length ? "" : " disabled"}>Load</button>
      </div>
    </div>
    <div class="setViewTags tags">${e.tags.map((g) => tagChip(g)).join("") || '<span class="muted small">No set tags</span>'}</div>
    <p class="muted small">＋ puts one task on the timer by itself. Drag a task onto another set to move it there.</p>
    ${memberListHTML(e)}`;
}

function onSetViewClick(ev) {
  const id = view.setViewId;
  const entry = id ? lib.findEntry(id) : null;
  if (!entry) return;
  if (ev.target.closest("#setViewBack")) { closeSetView(); return; }
  const mbtn = ev.target.closest("button[data-lm]");
  if (mbtn) {
    const li = mbtn.closest(".libMember");
    return memberAction(li.dataset.set, li.dataset.task, mbtn.dataset.lm);
  }
  const btn = ev.target.closest("button[data-sv]");
  if (!btn || btn.disabled) return;
  const act = btn.dataset.sv;
  if (act === "edit") return openSetEditor({ id, onSaved: () => renderSetView() });
  if (act === "addTasks") return openSendDialog(null, { setId: id });
  if (act === "append") return restore(id, "append");
  if (act === "load") return restore(id, "replace");
}

/* ---------- "put this task in a set" (from a task row) ---------- */
let sendTargetSet = null;

export function openSendDialog(task = null, { setId = null } = {}) {
  view.sendTaskId = task ? task.id : null;
  sendTargetSet = setId || (task ? null : sendTargetSet);
  renderSend();
  const dlg = $("#sendDlg");
  if (!dlg.open) dlg.showModal();
}

function renderSend() {
  const body = $("#sendBody");
  const task = view.sendTaskId ? state.tasks.find((t) => t.id === view.sendTaskId) : null;
  const sets = lib.sortedEntries();

  if (task) {
    const home = lib.setOfTask(task);
    $("#sendTitle").textContent = `Put “${task.name}” in a set`;
    body.innerHTML =
      `<p class="muted small">A task lives in one set at a time${home ? `, and this one is in “${esc(home.name)}”` : ""}. Picking another set moves it there, with its current estimate and tags.</p>
       <ul class="sendList">` + (sets.length ? sets.map((e) => {
         const has = lib.inEntry(e, task);
         return `<li>
            <button type="button" class="sendPick" data-send="${e.id}"${has ? " disabled" : ""}>
              <span class="sendName">${esc(e.name)}</span>
              <span class="muted small">${e.tasks.length} task${e.tasks.length === 1 ? "" : "s"}${has ? " · already here" : ""}</span>
              <span class="tags">${e.tags.map((g) => tagChip(g)).join("")}</span>
            </button>
         </li>`;
       }).join("") : '<li class="muted small">No sets yet.</li>') +
      `</ul>
       <div class="row wrap">
         <button type="button" id="sendRefresh"${home ? "" : " hidden"}>Refresh its estimate and tags</button>
         <button type="button" id="sendRemove" class="danger"${home ? "" : " hidden"}>Remove from its set</button>
         <button type="button" id="sendNew" class="primary">＋ New set…</button>
       </div>`;
    return;
  }

  // No task: choose tasks to put into a set.
  const e = sendTargetSet ? lib.findEntry(sendTargetSet) : null;
  $("#sendTitle").textContent = e ? `Add tasks to “${e.name}”` : "Add tasks to a set";
  const rows = state.tasks.map((t) => {
    const inHere = e && lib.inEntry(e, t);
    const home = lib.setOfTask(t);
    return `<li><button type="button" class="sendPick" data-addtask="${t.id}"${inHere ? " disabled" : ""}>
        <span class="sendName">${esc(t.name)}</span>
        <span class="muted small">${inHere ? "already in this set" : home ? `moves out of “${esc(home.name)}”` : "not in a set"} · ${fmtLong(t.est)}</span>
        <span class="tags">${t.tags.map((g) => tagChip(g)).join("")}</span>
      </button></li>`;
  }).join("");
  body.innerHTML = !state.tasks.length
    ? `<p class="muted small">There are no tasks on the timer to add. Add one first, then put it in this set.</p>`
    : `<p class="muted small">Click tasks to put them in this set. Click again to take one back out.</p><ul class="sendList">${rows}</ul>`;
}

async function onSendClick(ev) {
  const b = ev.target.closest("button");
  if (!b) return;
  const task = view.sendTaskId ? state.tasks.find((t) => t.id === view.sendTaskId) : null;

  if (b.id === "sendNew" && task) {
    const home = lib.setOfTask(task);
    if (home) { toast(`“${task.name}” is already in “${home.name}”.`, "info"); return; }
    // A set already named after the task is the one to use (filing it there needs no question);
    // otherwise ask for a name, with the task's own name already in the box.
    const sameName = entries().find((x) => nameKey(x.name) === nameKey(task.name));
    if (sameName) {
      lib.addMember(sameName.id, task);
      toast(`Added “${task.name}” to “${sameName.name}”.`, { type: "success" });
      $("#sendDlg").close();
      afterLibraryChange();
      return;
    }
    // Nothing named after the task yet: ask for a name (the task's own name is filled in) and
    // make the set, then put the task in it.
    b.disabled = true;
    const id = await askNewSetName(task.name);
    b.disabled = false;
    if (!id) return; // the name prompt was cancelled: the set picker stays open
    const created = lib.findEntry(id);
    const now = liveTask(task);
    if (!created || !now) return;
    lib.addMember(created.id, now);
    toast(`Added “${now.name}” to “${created.name}”.`, { type: "success" });
    $("#sendDlg").close();
    afterLibraryChange();
    return;
  }
  if (b.id === "sendRefresh" && task) {
    const home = lib.setOfTask(task);
    if (home) { lib.addMember(home.id, task); toast(`Refreshed “${task.name}” in “${home.name}”.`, "success"); afterLibraryChange(); }
    return;
  }
  if (b.id === "sendRemove" && task) {
    const home = lib.setOfTask(task);
    if (home) { lib.removeMember(home.id, task.name); toast(`Took “${task.name}” out of “${home.name}”.`, "success"); }
    $("#sendDlg").close();
    afterLibraryChange();
    return;
  }
  if (b.dataset.send && task) {
    const target = lib.findEntry(b.dataset.send);
    if (!target) return;
    const res = lib.moveTask(task, target.id);
    const from = ((res && res.from) || []).filter((x) => x.id !== target.id).map((x) => x.name);
    toast(from.length ? `Moved “${task.name}” to “${target.name}”.` : `Added “${task.name}” to “${target.name}”.`, "success");
    $("#sendDlg").close();
    afterLibraryChange();
    return;
  }
  if (b.dataset.addtask) {
    const t = state.tasks.find((x) => x.id === b.dataset.addtask);
    if (!t || !sendTargetSet) return;
    const target = lib.findEntry(sendTargetSet);
    if (!target) return;
    lib.moveTask(t, target.id);
    toast(`Added “${t.name}” to “${target.name}”.`, "success");
    afterLibraryChange();
  }
}

/* ---------- the task row's library control (main list) ---------- */
export function taskInLibrary(task) {
  return !!lib.setOfTask(task);
}

/* The set holding a live task (for labels). */
export const setOfTask = (task) => lib.setOfTask(task);

/*
 * A task handed to this module may have been read a moment before a commit() swapped the live
 * task objects, so everything re-reads by id: the blueprint must describe the task as it is now,
 * and an orphaned object must never be written into a set.
 */
const liveTask = (task) => (task && task.id ? state.tasks.find((t) => t.id === task.id) || task : task);

export function saveTaskToLibrary(task, { preferId = null } = {}) {
  let res = null;
  try {
    res = lib.saveTask(liveTask(task), { preferId });
  } catch (e) {
    // Storage full, or a task that vanished under us: say so instead of throwing out of a click.
    toast(e.message || "Could not save that task to the library.", "error");
    return null;
  }
  if (!res || !res.entry) { toast("Could not save that task.", "error"); return null; }
  view.libOpen.add(res.entry.id);
  toast(res.created ? `Added “${task.name}” to “${res.entry.name}”.` : `Updated “${task.name}” in “${res.entry.name}”.`, "success");
  return res.entry;
}

/* Put a task into the set the user picks. With no sets at all, saving needs no question. */
export function sendTaskToLibrary(task) {
  // One press means one action: a dialog that is already up is this press's answer, so a second
  // press (the rest of a press/release pair landing after the repaint) must not act on the row that
  // took the button's place - it would put a different task into a set.
  if (view.sendTaskId || $("#sendDlg").open) return null;
  const live = liveTask(task);
  if (!live) return null;
  if (entries().length) return openSendDialog(live);
  toast(`“${live.name}” saved to a set of its own. Click the book again to move it into another one.`, { type: "success", ms: 4000 });
  // With no sets yet, saving needs no question - but a save that did not happen (no storage, a
  // task that vanished) means nothing was filed, so the user still gets to choose a set.
  // A save that did not happen (no storage, a task that vanished under us) leaves the task
  // unsaved, so the question is still worth asking instead of silently doing nothing.
  const saved = saveTaskToLibrary(live);
  if (saved) return saved;
  return openSendDialog(liveTask(task) || live);
}

export function removeTaskFromLibrary(task) {
  const home = lib.setOfTask(liveTask(task));
  if (!home) { toast(`“${task.name}” is not in the library.`, "info"); return; }
  lib.removeMember(home.id, task.name);
  toast(`Took “${task.name}” out of “${home.name}”.`, "success");
}

/*
 * Exchange two tasks between the sets they live in (the row menu's "Exchange with…"): the two
 * tasks trade places, so each set keeps its shape and gets the other's task instead.
 */
export async function exchangeTaskWith(task) {
  const others = state.tasks.filter((t) => t.id !== task.id);
  if (!others.length) { toast("There is no other task to exchange with.", "info"); return; }
  const home = lib.setOfTask(task);
  const res = await picker(`Exchange “${task.name}”${home ? ` (in “${home.name}”)` : " (in no set)"} with…`, {
    items: others.map((t) => {
      const h = lib.setOfTask(t);
      return { id: t.id, label: esc(t.name), sub: h ? `in “${esc(h.name)}”` : "not in a set" };
    }),
    ok: "Exchange",
    min: 1,
    minMsg: "Pick the task to trade places with.",
  });
  if (!res) return;
  const other = state.tasks.find((t) => t.id === res.ids[0]);
  if (!other) return;
  const r = lib.exchangeTasks(task, other);
  if (r && r.same) { toast("Both tasks are already in the same set.", "info"); return; }
  const a = lib.setOfTask(task), b = lib.setOfTask(other);
  toast(`Exchanged: “${task.name}” is in ${a ? `“${a.name}”` : "no set"}, “${other.name}” is in ${b ? `“${b.name}”` : "no set"}.`, "success");
}

/* Dropping a dragged task row onto a set folder in the library. */
export function dropTaskIntoSet(task, toSetId) {
  const target = lib.findEntry(toSetId);
  if (!target) return;
  const from = lib.setOfTask(task);
  if (from && from.id === toSetId) { saveTaskToLibrary(task, { preferId: toSetId }); return; }
  lib.moveTask(task, toSetId);
  view.libOpen.add(toSetId);
  toast(from ? `Moved “${task.name}” from “${from.name}” to “${target.name}”.` : `Added “${task.name}” to “${target.name}”.`, "success");
}

/* Dropping a set member onto another set folder (within the library). */
function dropMemberIntoSet(taskName, fromSetId, toSetId) {
  if (fromSetId === toSetId) return;
  const from = lib.findEntry(fromSetId);
  const to = lib.findEntry(toSetId);
  const bp = from && from.tasks.find((x) => x.name === taskName);
  if (!from || !to || !bp) return;
  const live = state.tasks.find((t) => nameKey(t.name) === nameKey(bp.name));
  lib.addMember(to.id, live || bp);
  lib.removeMember(from.id, bp.name);
  view.libOpen.add(to.id);
  toast(`Moved “${bp.name}” from “${from.name}” to “${to.name}”.`, "success");
}

/* ---------- library file export / import ---------- */
function exportLibrary() {
  const data = { app: "timer-organizer-library", version: 2, exportedAt: new Date().toISOString(), entries: lib.store.entries };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  a.download = `timer-library-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast("Library exported.", { type: "success" });
}

async function importLibraryFile(e) {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  try {
    const raw = JSON.parse(await f.text());
    let entries = null;
    if (Array.isArray(raw.entries)) entries = raw.entries;
    else if (Array.isArray(raw.tasks)) entries = [lib.entryFromImport(raw)]; // a full app export
    else if (raw.state) entries = [lib.entryFromImport(raw)];
    if (!entries || !entries.length) throw new Error("No saved sets or tasks found in that file.");
    if (!(await ask(`Add ${entries.length} saved set${entries.length === 1 ? "" : "s"} to the library?`, "Import"))) return;
    let n = 0;
    for (const ent of entries) {
      try {
        lib.saveEntry({ name: ent.name || "Imported set", tasks: (ent.tasks || []).map(blueprintOf), tags: ent.tags || [], isTemplate: !!ent.isTemplate });
        n++;
      } catch { /* skip bad entry */ }
    }
    renderLibrary();
    toast(`Imported ${n} saved set${n === 1 ? "" : "s"}.`, { type: "success" });
  } catch (err) {
    toast("Import failed: " + err.message, "error");
  }
}

/* ---------- init ---------- */
export function initLibrary() {
  $("#libraryBtn").onclick = openLibrary;
  $("#libraryClose").onclick = () => $("#libraryDlg").close();
  $("#libList").addEventListener("click", onLibClick);
  $("#libSaveCurrent").onclick = async () => { await promptSaveCurrentSet(); if ($("#libraryDlg").open) renderLibrary(); };
  $("#libNewSet").onclick = () => openSetEditor({});
  $("#libSearch").addEventListener("input", (e) => { view.libQuery = e.target.value; renderLibrary(); });
  $("#libExport").onclick = exportLibrary;
  $("#libImport").onclick = () => $("#libFile").click();
  $("#libFile").onchange = importLibraryFile;

  $("#setForm").onsubmit = submitSet;
  $("#setCancel").onclick = () => $("#setDlg").close();

  $("#setViewBody").addEventListener("click", onSetViewClick);
  $("#setViewClose").onclick = closeSetView;

  $("#sendBody").addEventListener("click", onSendClick);
  $("#sendClose").onclick = () => $("#sendDlg").close();
  /*
   * Light dismiss. A modal dialog is a fixed overlay, so a click that misses its body lands on the
   * <dialog> element itself. This is deliberately a document-level click handler and not a
   * pointerdown one: a modal dialog swallows presses on its backdrop, and synthesised clicks (a
   * keyboard-invoked button, a test harness) arrive without a mousedown at all. A plain click
   * handler on the dialog catches every one of those cases, and it needs no state to get out of
   * step with a press that never got a release.
   */
  for (const id of ["#sendDlg", "#pickDlg"]) {
    $(id).addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  }

  // --- drag and drop: a task row, or a set member, onto a set folder ---
  const LIBMEMBER = "application/x-timer-libmember";
  const LIBTASK = "application/x-timer-task";
  const readDrag = (dt) => {
    try {
      const m = JSON.parse(dt.getData(LIBMEMBER) || "null");
      if (m && m.set && m.task) return { kind: "member", ...m };
      const t = JSON.parse(dt.getData(LIBTASK) || "null");
      if (t && t.id) return { kind: "task", id: t.id };
    } catch {}
    return null;
  };
  const types = (dt) => [...(dt.types || [])];

  $("#libList").addEventListener("dragstart", (e) => {
    const li = e.target.closest(".libMember");
    if (!li) return;
    e.dataTransfer.setData(LIBMEMBER, JSON.stringify({ set: li.dataset.set, task: li.dataset.task }));
    e.dataTransfer.effectAllowed = "move";
    li.classList.add("dragging");
  });
  $("#libList").addEventListener("dragend", (e) => {
    e.target.closest?.(".libMember")?.classList.remove("dragging");
    for (const x of $("#libList").querySelectorAll(".dropTarget")) x.classList.remove("dropTarget");
  });
  $("#libList").addEventListener("dragover", (e) => {
    const item = e.target.closest(".libItem");
    if (!item || !types(e.dataTransfer).some((t) => t === LIBMEMBER || t === LIBTASK)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    for (const x of $("#libList").querySelectorAll(".dropTarget")) if (x !== item) x.classList.remove("dropTarget");
    item.classList.add("dropTarget");
  });
  $("#libList").addEventListener("dragleave", (e) => {
    const item = e.target.closest(".libItem");
    if (item && !item.contains(e.relatedTarget)) item.classList.remove("dropTarget");
  });
  $("#libList").addEventListener("drop", (e) => {
    const item = e.target.closest(".libItem");
    if (!item) return;
    e.preventDefault();
    item.classList.remove("dropTarget");
    const d = readDrag(e.dataTransfer);
    if (!d) return;
    if (d.kind === "member") return dropMemberIntoSet(d.task, d.set, item.dataset.id);
    const t = state.tasks.find((x) => x.id === d.id);
    if (t) dropTaskIntoSet(t, item.dataset.id);
  });

  lib.loadLibrary();
  // A listener, not a call: subscribing must not run the repaint now, only after a change.
  lib.onLibraryChange(() => afterLibraryChange());

}

