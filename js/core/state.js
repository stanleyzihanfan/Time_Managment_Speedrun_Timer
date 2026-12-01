// The saved app data (tasks + timer) and the functions that change it.
import { KEY, SCHEMA } from "./constants.js";
import { now, uid } from "./util.js";
import { cleanTags } from "./tagdata.js";
import { nameKey } from "./names.js";

export function blank() {
  return {
    schema: SCHEMA,
    tasks: [],
    offTrack: 0,
    selectedId: null,
    running: false,
    segStart: 0,
    totalAccum: 0,
    updatedAt: 0,
  };
}

/* One task, cleaned. Unknown fields are dropped: the shape is the contract. */
export function cleanTask(t) {
  return {
    id: String(t.id || uid()),
    name: String(t.name || "Task").slice(0, 80),
    est: Math.max(0, Number(t.est) || 0),
    elapsed: Math.max(0, Number(t.elapsed) || 0),
    done: !!t.done,
    tags: cleanTags(t.tags),
    created: Number(t.created) || 0,
    // A1: inactive tasks are ignored by the plan (Expected end) but still track time.
    active: t.active === undefined ? true : !!t.active,
    // Per-task opt-out of run history / analytics.
    logHistory: t.logHistory === undefined ? true : !!t.logHistory,
  };
}

export function sanitize(s) {
  const b = blank();
  if (!s || !Array.isArray(s.tasks)) throw new Error("Not a Timer Organizer file");
  b.tasks = s.tasks.map((t) => cleanTask(t));
  b.offTrack = Math.max(0, Number(s.offTrack) || 0);
  b.totalAccum = Math.max(0, Number(s.totalAccum) || 0);
  b.selectedId = b.tasks.some((t) => t.id === s.selectedId && !t.done) ? s.selectedId : null;
  b.running = !!s.running;
  b.segStart = Number(s.segStart) || 0;
  b.updatedAt = Number(s.updatedAt) || 0;
  if (b.running && !b.segStart) b.running = false;
  return b;
}

/* Duplicate names are blocked at the UI level, but older data may still contain them.
   Analytics groups by nameKey, so a duplicate pair simply pools into one series. */
export function duplicateNameKeys(tasks) {
  const seen = new Map();
  for (const t of tasks) {
    const k = nameKey(t.name);
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  return [...seen].filter(([, n]) => n > 1).map(([k]) => k);
}

function load() {
  try {
    return sanitize(JSON.parse(localStorage.getItem(KEY)));
  } catch {
    return blank();
  }
}

// One shared object. Other modules read it directly; replaceState() swaps its contents.
export const state = load();
export function replaceState(next) { Object.assign(state, next); }

export const selTask = () => state.tasks.find((t) => t.id === state.selectedId) || null;
export const findTask = (id) => state.tasks.find((t) => t.id === id) || null;
export const nameKeyOf = (t) => nameKey(t && t.name);

/* Move running time into the active entry (selected task or Off-Track). */
export function commit() {
  if (!state.running) return;
  const n = now();
  const d = Math.max(0, n - state.segStart);
  const t = selTask();
  if (t) t.elapsed += d; else state.offTrack += d;
  state.totalAccum += d;
  state.segStart = n;
}

export function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { console.warn("Could not save", e); }
}

// Things that should happen after every save (re-render, cloud push). Registered in main.js.
const subscribers = [];
export function subscribe(fn) { subscribers.push(fn); }

export function save() {
  state.schema = SCHEMA;
  state.updatedAt = now();
  persist();
  // One subscriber that throws (or fails to return) must never stop the others: the redraw and
  // the cloud push are independent jobs, and a broken renderer cannot be allowed to cost the push.
  for (const fn of subscribers) {
    try { fn(); } catch (e) { console.warn("A save listener failed:", e); }
  }
}

export function mutate(fn) {
  commit();
  fn();
  save();
}
