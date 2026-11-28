// The Library dialog: save the current run (or a selection) as a reusable set,
// then load it back later - replace, append, or only fill in missing tasks.
import { $ } from "../core/dom.js";
import { state, mutate, save } from "../core/state.js";
import { view, bulkSel, resetBulk, refresh } from "../core/view.js";
import { fmtLong } from "../core/time.js";
import { now } from "../core/util.js";
import { nameKey, nameTaken } from "../core/names.js";
import { snapshotRun } from "../core/runs.js";
import { SAVE_REASONS } from "../core/reasons.js";
import * as lib from "../core/library.js";
import { ask, choose, askText } from "../ui/dialogs.js";
import { toast } from "../ui/toast.js";
import { visibleTasks } from "./listbar.js";

/* Snapshot a task list into a blueprint (name / est / tags only - never elapsed, done or ids). */
const blueprintOf = (t) => ({ name: t.name, est: t.est, tags: t.tags.map((g) => ({ ...g })) });

/* Tasks to save: the bulk selection when one exists, otherwise everything shown. */
export function tasksToSave() {
  if (view.bulk && bulkSel.size) return state.tasks.filter((t) => bulkSel.has(t.id));
  return visibleTasks().length ? visibleTasks() : state.tasks;
}

/* "Save current set" from the toolbar/library dialog. Returns the new entry or null. */
export async function promptSaveCurrentSet({ presetName } = {}) {
  const tasks = tasksToSave();
  if (!tasks.length) { toast("There are no tasks to save yet."); return null; }
  const suggestion = presetName || (view.bulk && bulkSel.size ? `Selected ${tasks.length} tasks` : `Set of ${tasks.length}`);
  const name = await askText(`Name for this set of ${tasks.length} task${tasks.length === 1 ? "" : "s"}`, { value: suggestion, ok: "Save set" });
  if (!name) return null;
  try {
    const entry = lib.saveEntry({ name, tasks: tasks.map(blueprintOf) });
    toast(`Saved "${entry.name}" to the library.`, { type: "success" });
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

/* ---------- dialog ---------- */
export function openLibrary() {
  renderLibrary();
  $("#libraryDlg").showModal();
}

function entryHTML(e) {
  const est = lib.totalEst(e);
  const names = e.tasks.slice(0, 6).map((t) => esc2(t.name)).join(", ") + (e.tasks.length > 6 ? ", …" : "");
  return `<li class="libItem" data-id="${e.id}">
    <div class="libHead">
      <span class="libName">${esc2(e.name)}${e.isTemplate ? ' <span class="pill small">template</span>' : ""}</span>
      <span class="muted">${e.tasks.length} task${e.tasks.length === 1 ? "" : "s"} · ${fmtLong(est)}</span>
    </div>
    <div class="libTasks muted">${names}</div>
    <div class="libBtns">
      <button type="button" data-lib="load" class="primary">Load</button>
      <button type="button" data-lib="append">Append</button>
      <button type="button" data-lib="current">Fill missing</button>
      <button type="button" data-lib="rename">Rename</button>
      <button type="button" data-lib="dup">Duplicate</button>
      <button type="button" data-lib="tpl">${e.isTemplate ? "Untemplate" : "Template"}</button>
      <button type="button" data-lib="del" class="danger">Delete</button>
    </div>
  </li>`;
}

const esc2 = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function renderLibrary() {
  const list = lib.searchEntries(view.libQuery);
  const ul = $("#libList");
  ul.innerHTML = list.length
    ? list.map(entryHTML).join("")
    : `<li class="muted emptyLib">No saved sets yet. Use <b>Save current set</b> to make one.</li>`;
  $("#libCount").textContent = `${lib.store.entries.length} saved`;
  $("#libSearch").value = view.libQuery;
}

async function onLibClick(e) {
  const btn = e.target.closest("button[data-lib]");
  if (!btn) return;
  const id = btn.closest(".libItem").dataset.id;
  const entry = lib.findEntry(id);
  if (!entry) return;
  const act = btn.dataset.lib;

  if (act === "load") return restore(id, "replace");
  if (act === "append") return restore(id, "append");
  if (act === "current") return restore(id, "current");

  if (act === "rename") {
    const name = await askText("Rename saved set", { value: entry.name, ok: "Rename" });
    if (!name) return;
    lib.setEntryName(id, name);
    renderLibrary();
    return;
  }
  if (act === "dup") {
    lib.duplicateEntry(id);
    renderLibrary();
    toast("Duplicated.", { type: "success" });
    return;
  }
  if (act === "tpl") {
    lib.setTemplate(id, !entry.isTemplate);
    renderLibrary();
    return;
  }
  if (act === "del") {
    if (entry.isTemplate && !(await ask(`"${entry.name}" is a template. Delete it anyway?`, "Delete"))) return;
    lib.deleteEntry(id);
    renderLibrary();
    toast("Deleted from the library.", { type: "success" });
  }
}

/* Save the current set directly from the dialog (no name prompt if the dialog was opened from the toolbar). */
async function saveCurrentFromDialog() {
  const entry = await promptSaveCurrentSet();
  if (entry) renderLibrary();
}

/* Library file export / import (kept separate from the full app export). */
function exportLibrary() {
  const data = { app: "timer-organizer-library", version: 1, exportedAt: new Date().toISOString(), entries: lib.store.entries };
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
        lib.saveEntry({ name: ent.name || "Imported set", tasks: (ent.tasks || []).map((t) => blueprintOf(t)), isTemplate: !!ent.isTemplate });
        n++;
      } catch { /* skip bad entry */ }
    }
    renderLibrary();
    toast(`Imported ${n} saved set${n === 1 ? "" : "s"}.`, { type: "success" });
  } catch (err) {
    toast("Import failed: " + err.message, { type: "error" });
  }
}

export function initLibrary() {
  $("#libraryBtn").onclick = openLibrary;
  $("#libraryClose").onclick = () => $("#libraryDlg").close();
  $("#libList").addEventListener("click", onLibClick);
  $("#libSaveCurrent").onclick = saveCurrentFromDialog;
  $("#libSearch").addEventListener("input", (e) => { view.libQuery = e.target.value; renderLibrary(); });
  $("#libExport").onclick = exportLibrary;
  $("#libImport").onclick = () => $("#libFile").click();
  $("#libFile").onchange = importLibraryFile;
  lib.loadLibrary();
  lib.onLibraryChange(() => { if ($("#libraryDlg").open) renderLibrary(); });
}

/* ---------- one task at a time (the row menu) ---------- */
/*
 * A set is named after the task, so "Add to library" on "Walk" gives a one-task set called
 * "Walk" - which loads by name and merges instead of duplicating. Adding the same task twice
 * updates that set instead of making a second one.
 */
const setForTask = (name) => lib.store.entries.find((e) => nameKey(e.name) === nameKey(name)) || null;

export function taskInLibrary(task) {
  const entry = setForTask(task.name);
  return entry ? entry.tasks.some((bp) => nameKey(bp.name) === nameKey(task.name)) : false;
}

/* Add (or refresh) this task in the library. Returns the set that now holds it. */
export function saveTaskToLibrary(task) {
  const bp = blueprintOf(task);
  const entry = setForTask(task.name);
  try {
    const saved = entry
      ? lib.saveEntry({ id: entry.id, name: entry.name, tasks: mergeBlueprint(entry.tasks, bp) })
      : lib.saveEntry({ name: task.name, tasks: [bp] });
    toast(`Added "${task.name}" to the library.`, { type: "success" });
    return saved;
  } catch (e) {
    toast(e.message, { type: "error" });
    return null;
  }
}

/* Take this task out of the library, removing a set that was only holding it. */
export function removeTaskFromLibrary(task) {
  const entry = setForTask(task.name);
  if (!entry) { toast(`"${task.name}" is not in the library.`, { type: "info" }); return; }
  const rest = entry.tasks.filter((bp) => nameKey(bp.name) !== nameKey(task.name));
  if (rest.length) lib.saveEntry({ id: entry.id, name: entry.name, tasks: rest });
  else lib.deleteEntry(entry.id);
  toast(`Removed "${task.name}" from the library.`, { type: "success" });
}

/* Same-named blueprint is replaced (estimate/tags updated), others are kept. */
function mergeBlueprint(tasks, bp) {
  const k = nameKey(bp.name);
  const out = tasks.filter((x) => nameKey(x.name) !== k);
  out.push(bp);
  return out;
}
