// Saved task sets ("catalogue"). A library entry is a folder of member tasks: the members are
// plain blueprints - name / estimate / tags - and never live per-run facts. Restoring
// re-instantiates the blueprint and merges into tasks that already exist by nameKey, so loading
// twice is harmless.
//
// A task can be a member of one set at a time (the guaranteed invariant); moving it to another
// set is a transfer, not a copy. A set may be empty and a set has tags of its own, exactly like
// a task does.
import { LIB_KEY } from "./constants.js";
import { now, uid } from "./util.js";
import { cleanTags, tagKey } from "./tagdata.js";
import { nameKey, uniqueName } from "./names.js";
import { blank, replaceState, state } from "./state.js";

export const store = { entries: [], tombstones: {} };

/* ---------- clean ---------- */
export function cleanBlueprint(bp) {
  const name = String((bp && bp.name) || "Task").trim().slice(0, 80) || "Task";
  // `id` ties a set member to the registered task it came from, so a task row can say "saved in
  // <set>" without matching names. It is not required: sets saved before this shape have none.
  const id = bp && bp.id ? String(bp.id) : "";
  return {
    ...(id ? { id } : {}),
    name,
    est: Math.max(0, Number(bp.est) || 0),
    tags: cleanTags(bp.tags),
  };
}

export function cleanEntry(e) {
  // One member per task name: a hand-edited or merged file must not hold the same task twice.
  const seen = new Set();
  const members = (Array.isArray(e.tasks) ? e.tasks : []).map(cleanBlueprint).filter((t) => {
    const k = nameKey(t.name);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return {
    id: String(e.id || uid()),
    name: String(e.name || "Saved set").trim().slice(0, 80) || "Saved set",
    isTemplate: !!e.isTemplate,
    tags: cleanTags(e.tags),
    createdAt: Number(e.createdAt) || now(),
    updatedAt: Number(e.updatedAt) || 0,
    tasks: members,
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

/*
 * Save a set (or overwrite an existing one by id). `tasks` are the members.
 * An empty set is legitimate (it can be emptied after it was made), so it is always allowed.
 */
export function saveEntry({ id = null, name, tasks, isTemplate = false, tags, allowEmpty = true }) {
  const exists = id ? findEntry(id) : null;
  // saveEntry() is documented as "create or overwrite by id"; a fresh id is a create.
  const entry = cleanEntry({
    // An explicit id is honoured (a create that needs its id before the repaint); otherwise mint one.
    id: exists ? exists.id : id ? String(id) : uid(),
    name: exists && !name ? exists.name : uniqueEntryName(name || "Saved set", exists ? exists.id : null),
    isTemplate: isTemplate || (exists ? exists.isTemplate : false),
    tags: tags !== undefined ? tags : exists ? exists.tags : [],
    createdAt: exists ? exists.createdAt : now(),
    updatedAt: now(),
    tasks,
  });
  if (!entry.tasks.length && !allowEmpty) throw new Error("A set needs at least one task.");
  if (exists) Object.assign(exists, entry);
  else store.entries.push(entry);
  const ok = persistLibrary();
  if (!ok) throw new Error("Storage is full. Delete some saved sets and try again.");
  changed();
  return entry;
}

/*
 * Make a new set, empty. `beforeSave` runs before the store notifies its listeners: a new set is
 * meant to be open (expanded) straight away, and the notification already repaints, so the caller
 * that marks it open must do so first or the repaint would show it closed.
 */
export function createEntry(name = "New set", tags = [], { beforeSave = null } = {}) {
  if (beforeSave) {
    // The id is minted here so `beforeSave` can name it; saveEntry() keeps an id it is given.
    const id = uid();
    beforeSave(id);
    return saveEntry({ id, name, tasks: [], tags, allowEmpty: true });
  }
  return saveEntry({ name, tasks: [], tags, allowEmpty: true });
}

export function uniqueEntryName(name, exceptId) {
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

/* Replace a set's own tags. */
export function setEntryTags(id, tags) {
  const e = findEntry(id);
  if (!e) return;
  e.tags = cleanTags(tags);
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

/* ---------- membership ---------- */
const sameTask = (bp, key) => nameKey(bp.name) === key;

export function inEntry(entry, task) {
  const t = typeof task === "string" ? { name: task } : task;
  return !!entry && entry.tasks.some((bp) => sameTask(bp, nameKey(t.name)));
}

/* Every set holding this task (normally 0 or 1; a merged or imported library may hold more). */
export function setsOfTask(task) {
  if (!task || !task.name) return [];
  const k = nameKey(task.name);
  return store.entries.filter((e) => e.tasks.some((bp) => sameTask(bp, k)));
}

/* The one set holding a task, or null. */
export const setOfTask = (task) => setsOfTask(task)[0] || null;

/* Blueprint for a live task: name / estimate / tags, plus its id so the link survives a rename. */
export const blueprintOf = (t) => ({ id: t.id, name: t.name, est: t.est, tags: t.tags.map((g) => ({ ...g })) });

/*
 * Add a task to a set. Returns { entry, created, updated } - `created` is true when the member
 * was new, `updated` when the set already had that task and its estimate/tags were refreshed.
 */
export function addMember(entryId, task) {
  const e = findEntry(entryId);
  if (!e) return null;
  const bp = cleanBlueprint(blueprintOf(task));
  const k = nameKey(bp.name);
  const i = e.tasks.findIndex((x) => sameTask(x, k));
  const updated = i >= 0;
  if (updated) e.tasks[i] = { ...bp };
  else e.tasks.push(bp);
  e.updatedAt = now();
  persistLibrary();
  changed();
  return { entry: e, created: !updated, updated };
}

/* "Add or refresh this task in the library" from the task row: update in place when the task is
 * already saved anywhere, otherwise put it in `preferId` (or a set named after it, or a new one). */
export function saveTask(task, { preferId = null } = {}) {
  const current = setOfTask(task);
  // Every path answers { created, updated, entry } - the shape callers report on, whether the
  // set was made for this task or the task joined one that already existed.
  if (current) return { ...addMember(current.id, task), created: false, updated: true, entry: current };
  let target = preferId ? findEntry(preferId) : null;
  // A set named after the task is the one-task-set behaviour: adding "Walk" twice updates
  // "Walk" instead of making a second set.
  if (!target) target = store.entries.find((e) => nameKey(e.name) === nameKey(task.name)) || null;
  const createdSet = !target;
  if (createdSet) target = saveEntry({ name: task.name, tasks: [blueprintOf(task)], allowEmpty: true });
  return { ...addMember(target.id, task), created: createdSet, updated: !createdSet, entry: target };
}

/* Drop a task out of a set (by name). The set stays, even if it becomes empty. */
export function removeMember(entryId, taskName) {
  const e = findEntry(entryId);
  if (!e) return null;
  const before = e.tasks.length;
  e.tasks = e.tasks.filter((bp) => !sameTask(bp, nameKey(taskName)));
  if (e.tasks.length === before) return null;
  e.updatedAt = now();
  persistLibrary();
  changed();
  return e;
}

/* Move a task from whichever set holds it into `toId` (dropping it from the others). */
export function moveTask(task, toId) {
  const target = findEntry(toId);
  if (!target) return null;
  const from = setsOfTask(task);
  for (const e of from) if (e.id !== toId) removeMember(e.id, task.name);
  return { ...addMember(toId, task), from };
}

/*
 * Swap the home of two tasks between sets: a goes to b's set, b goes to a's set, each carrying
 * its current estimate and tags. A task that was in no set simply ends up in the other's.
 */
export function exchangeTasks(a, b) {
  const sa = setOfTask(a), sb = setOfTask(b);
  if (sa && sb && sa.id === sb.id) return { same: true };
  for (const e of setsOfTask(a)) removeMember(e.id, a.name);
  for (const e of setsOfTask(b)) removeMember(e.id, b.name);
  // a fills b's old place and b fills a's. If one side had no set, the other side's set takes
  // both (nothing else exists to exchange it with).
  if (sb) addMember(sb.id, a); else saveTask(a, { preferId: sa ? sa.id : null });
  if (sa) addMember(sa.id, b); else saveTask(b, { preferId: sb ? sb.id : null });
  return { a: setOfTask(a), b: setOfTask(b) };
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
      const have = new Set(t.tags.map((g) => tagKey(g)));
      for (const g of bp.tags) {
        const k = tagKey(g);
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

/* Search sets by their own name, tags, and their member tasks. */
export function searchEntries(q) {
  const s = String(q || "").trim().toLowerCase();
  if (!s) return sortedEntries();
  return sortedEntries().filter((e) =>
    e.name.toLowerCase().includes(s) ||
    e.tags.some((g) => String(g.name || "").toLowerCase().includes(s)) ||
    e.tasks.some((t) => t.name.toLowerCase().includes(s))
  );
}
