// Saved task sets ("catalogue"). A library entry stores a blueprint - name / estimate / tags -
// and never live per-run facts (elapsed, done, ids). Restoring re-instantiates the blueprint and
// merges into tasks that already exist by nameKey, so loading twice is harmless.
import { LIB_KEY } from "./constants.js";
import { now, uid } from "./util.js";
import { cleanTags } from "./tagdata.js";
import { nameKey, uniqueName } from "./names.js";
import { blank, replaceState, state } from "./state.js";

export const store = { entries: [], tombstones: {} };

/* ---------- clean ---------- */
export function cleanBlueprint(bp) {
  const name = String((bp && bp.name) || "Task").trim().slice(0, 80) || "Task";
  return {
    name,
    est: Math.max(0, Number(bp.est) || 0),
    tags: cleanTags(bp.tags),
  };
}

export function cleanEntry(e) {
  const tasks = (Array.isArray(e.tasks) ? e.tasks : []).map(cleanBlueprint);
  return {
    id: String(e.id || uid()),
    name: String(e.name || "Saved set").trim().slice(0, 80) || "Saved set",
    isTemplate: !!e.isTemplate,
    createdAt: Number(e.createdAt) || now(),
    updatedAt: Number(e.updatedAt) || 0,
    tasks,
  };
}

/* ---------- persistence ---------- */
export function loadLibrary() {
  try {
    const raw = JSON.parse(localStorage.getItem(LIB_KEY));
    if (raw && Array.isArray(raw.entries)) {
      store.entries = raw.entries.map(cleanEntry);
      store.tombstones = raw.tombstones || {};
    }
  } catch {}
  return store;
}

export function persistLibrary() {
  try {
    localStorage.setItem(LIB_KEY, JSON.stringify(store));
  } catch (e) {
    console.warn("Could not save library", e);
    return false;
  }
  return true;
}

const listeners = [];
export function onLibraryChange(fn) { listeners.push(fn); }
function changed() { for (const fn of listeners) fn(); }

/* ---------- CRUD ---------- */
export function findEntry(id) { return store.entries.find((e) => e.id === id) || null; }

export function entryNameTaken(name, exceptId = null) {
  return store.entries.some((e) => e.id !== exceptId && nameKey(e.name) === nameKey(name));
}

/* Save a set of tasks as a new entry (or overwrite an existing one by id). */
export function saveEntry({ id = null, name, tasks, isTemplate = false }) {
  const exists = id ? findEntry(id) : null;
  const entry = cleanEntry({
    id: exists ? exists.id : uid(),
    name: uniqueEntryName(name || "Saved set", exists ? exists.id : null),
    isTemplate: isTemplate || (exists ? exists.isTemplate : false),
    createdAt: exists ? exists.createdAt : now(),
    updatedAt: now(),
    tasks,
  });
  if (!entry.tasks.length) throw new Error("Nothing to save: pick at least one task.");
  if (exists) Object.assign(exists, entry);
  else store.entries.push(entry);
  const ok = persistLibrary();
  if (!ok) throw new Error("Storage is full. Delete some saved sets and try again.");
  changed();
  return entry;
}

function uniqueEntryName(name, exceptId) {
  return uniqueName(name, store.entries.filter((e) => e.id !== exceptId).map((e) => e.name));
}

export function renameEntry(id, name) {
  setEntryName(id, name);
}

/* Rename an entry. Duplicate names are avoided unless allowDuplicate says otherwise. */
export function setEntryName(id, name, allowDuplicate = false) {
  const e = findEntry(id);
  if (!e) return;
  e.name = allowDuplicate ? String(name || e.name).trim().slice(0, 80) || e.name : uniqueEntryName(name, id);
  e.updatedAt = now();
  persistLibrary();
  changed();
}

export function deleteEntry(id) {
  store.entries = store.entries.filter((e) => e.id !== id);
  store.tombstones[id] = now();
  persistLibrary();
  changed();
}

/* Templates are pinned to the top and ask before deleting. */
export function setTemplate(id, on) {
  const e = findEntry(id);
  if (!e) return;
  e.isTemplate = !!on;
  e.updatedAt = now();
  persistLibrary();
  changed();
}

/* Copy an entry; copies are never templates. */
export function duplicateEntry(id) {
  const e = findEntry(id);
  if (!e) return null;
  const copy = cleanEntry({
    ...e,
    id: uid(),
    name: uniqueEntryName(e.name + " copy", null),
    isTemplate: false,
    createdAt: now(),
    updatedAt: now(),
  });
  store.entries.push(copy);
  persistLibrary();
  changed();
  return copy;
}

/* "My routine" from a full app export file -> a library entry. Validated before touching state. */
export function entryFromImport(raw) {
  const s = raw && raw.state ? raw.state : raw;
  if (!s || !Array.isArray(s.tasks)) throw new Error("That file has no tasks in it.");
  return {
    name: String(raw && raw.exportedAt ? "Imported " + raw.exportedAt.slice(0, 10) : "Imported set"),
    tasks: s.tasks.map(cleanBlueprint),
  };
}

/* ---------- restore ---------- */
/*
 * Merge blueprints into the live task list.
 *   - existing task with the same nameKey -> merge: fill in a missing estimate, union the tags,
 *     keep id / elapsed / done / created (you never lose time you already tracked)
 *   - otherwise -> new task with a fresh id
 * Returns how many were merged and how many were created.
 */
export function hydrate(blueprints) {
  let merged = 0, created = 0;
  for (const bp of blueprints.map(cleanBlueprint)) {
    const key = nameKey(bp.name);
    const t = state.tasks.find((x) => nameKey(x.name) === key);
    if (t) {
      merged++;
      // Merge never overwrites a time you already tracked; it only fills gaps.
      if (!t.est && bp.est) t.est = bp.est;
      const have = new Set(t.tags.map((g) => g.color + "|" + g.name.toLowerCase()));
      for (const g of bp.tags) {
        const k = g.color + "|" + g.name.toLowerCase();
        if (!have.has(k)) { t.tags.push({ ...g }); have.add(k); }
      }
    } else {
      created++;
      state.tasks.push({
        id: uid(),
        name: bp.name,
        est: bp.est,
        elapsed: 0,
        done: false,
        tags: bp.tags.map((g) => ({ ...g })),
        created: now(),
        active: true,
        logHistory: true,
      });
    }
  }
  return { merged, created };
}

/*
 * Restore a saved set into the run.
 *   mode "replace": wipe the run first (the "reset then pull from the catalogue" flow)
 *   mode "append" : add to whatever is there, merging by name
 *   mode "current": only add entries whose names are missing
 * snapshotRun must already have been called (or declined) by the caller.
 */
export function restoreEntry(entry, { mode = "append" } = {}) {
  const list = mode === "current"
    ? entry.tasks.filter((bp) => !state.tasks.some((t) => nameKey(t.name) === nameKey(bp.name)))
    : entry.tasks;

  if (mode === "replace") {
    const keep = { offTrack: 0, totalAccum: 0, running: false, segStart: 0, selectedId: null };
    const next = { ...blank(), ...keep };
    replaceState(next);
  }
  const res = hydrate(list);
  return { ...res, skipped: entry.tasks.length - list.length };
}

/* ---------- views ---------- */
export const countTasks = (e) => e.tasks.length;
export const totalEst = (e) => e.tasks.reduce((s, t) => s + t.est, 0);

export function sortedEntries() {
  return [...store.entries].sort((a, b) => Number(b.isTemplate) - Number(a.isTemplate) || a.name.localeCompare(b.name));
}

export function searchEntries(q) {
  const s = String(q || "").trim().toLowerCase();
  if (!s) return sortedEntries();
  return sortedEntries().filter((e) =>
    e.name.toLowerCase().includes(s) || e.tasks.some((t) => t.name.toLowerCase().includes(s))
  );
}
