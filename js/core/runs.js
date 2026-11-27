// Run history: what each tracked task spent, per "appearance". Analytics reads this.
// Stored separately from the live state so a reset can never take history with it.
import { RUNS_KEY, DEFAULT_HISTORY_CAP } from "./constants.js";
import { now, uid } from "./util.js";
import { cleanTags } from "./tagdata.js";
import { nameKey } from "./names.js";
import { state, commit } from "./state.js";
import { prefs, savePrefs } from "../features/prefs.js";

/*
 * One run = one stretch of tracked time, e.g. between two resets or library loads.
 *   { id, startedAt, endedAt, reason, total, offTrack, splits: [{ taskId, name, est, elapsed, done }] }
 * Splits only include tasks that opted into history (logHistory !== false).
 * store = { runs: [...oldest first...], tombstones: { id: deletedAt } }
 */
export const store = { runs: [], tombstones: {} };

/* ---------- persistence ---------- */
function read() {
  try {
    const raw = JSON.parse(localStorage.getItem(RUNS_KEY));
    if (raw && Array.isArray(raw.runs)) return raw;
  } catch {}
  return null;
}

function cleanRun(r) {
  const splits = (Array.isArray(r.splits) ? r.splits : []).map((s) => ({
    taskId: String(s.taskId || ""),
    name: String(s.name || "Task").slice(0, 80),
    est: Math.max(0, Number(s.est) || 0),
    elapsed: Math.max(0, Number(s.elapsed) || 0),
    done: !!s.done,
    tags: cleanTags(s.tags),
  }));
  return {
    id: String(r.id || uid()),
    startedAt: Number(r.startedAt) || 0,
    endedAt: Number(r.endedAt) || 0,
    reason: String(r.reason || "manual"),
    total: Math.max(0, Number(r.total) || 0),
    offTrack: Math.max(0, Number(r.offTrack) || 0),
    splits,
  };
}

export function loadRuns() {
  const raw = read();
  store.runs = raw ? raw.runs.map(cleanRun) : [];
  store.tombstones = (raw && raw.tombstones) || {};
  return store;
}

export function persistRuns() {
  try {
    localStorage.setItem(RUNS_KEY, JSON.stringify(store));
  } catch (e) {
    console.warn("Could not save history", e);
    return false;
  }
  return true;
}

/* Cap: 0 or -1 means keep everything. Positive means keep the newest N entries. */
export const capIsForever = () => Number(prefs.historyCap) <= 0;

export function enforceCap() {
  if (capIsForever()) return 0;
  const max = Math.max(1, Math.floor(Number(prefs.historyCap)));
  let removed = 0;
  while (store.runs.length > max) {
    const r = store.runs.shift();
    if (r) { store.tombstones[r.id] = now(); removed++; }
  }
  return removed;
}

/* ---------- captures ---------- */
const listeners = [];
export function onRunsChange(fn) { listeners.push(fn); }
function changed() { listeners.forEach((fn) => fn()); }

/* A run is worth keeping only if something was actually timed. */
function hasContent(run) {
  return run.total > 0 || run.splits.some((s) => s.elapsed > 0 || s.done);
}

/*
 * Fold the current live state into a history entry, then (optionally) hand control back
 * to the caller, which is about to reset or replace the state.
 * Returns the last recorded run (or the one already recorded for this stretch), or null.
 */
export function snapshotRun(reason = "manual") {
  return foldLive(reason).run;
}

/*
 * The two shapes of "the current stretch".
 *
 * bankedRun is what a snapshot stores: it closes the stretch here and now, so it is only
 * snapped once (reset, library load, import, delete). The reason it is folded separately:
 * Start banks a run that has only Off-Track so far, and the old live run must not be folded
 * a second time by the next reset under a different reason.
 *
 * liveRun is what analytics shows for the run still going: it always ends at "now" and only
 * exists when there is time on the clock that a snapshot has not already banked.
 */
const banked = { total: 0 }; // totalAccum already folded for the current stretch

const shape = (id, endedAt, reason, splits) => ({
  id,
  startedAt: Math.max(0, endedAt - state.totalAccum),
  endedAt,
  reason,
  total: state.totalAccum,
  offTrack: state.offTrack,
  splits,
});

function bankedRun(reason) {
  const splits = state.tasks
    .filter((t) => t.logHistory !== false)
    .filter((t) => t.elapsed > 0 || t.done)
    .map((t) => ({ taskId: t.id, name: t.name, est: t.est, elapsed: t.elapsed, done: t.done, tags: cleanTags(t.tags) }));
  return shape(uid(), now(), reason, splits);
}

/* Time that a snapshot for this stretch would still record. 0 means "nothing new to record". */
function freshTime() {
  return Math.max(0, state.totalAccum - banked.total);
}

function foldLive(reason) {
  commit();
  if (banked.total > state.totalAccum) banked.total = 0; // the clock went backwards: new stretch
  if (freshTime() <= 0) return { run: store.runs[store.runs.length - 1] || null, fresh: false };
  const run = bankedRun(reason);
  banked.total = state.totalAccum;
  if (!hasContent(run)) return { run: null, fresh: false };
  store.runs.push(run);
  enforceCap();
  persistRuns();
  changed();
  return { run, fresh: true };
}

/* Manual "save this run to history" without touching the live state. */
export function captureNow(reason = "manual") {
  return snapshotRun(reason);
}

export function deleteRun(id) {
  store.runs = store.runs.filter((r) => r.id !== id);
  store.tombstones[id] = now();
  persistRuns();
  changed();
}

export function clearRuns() {
  const t = now();
  for (const r of store.runs) store.tombstones[r.id] = t;
  store.runs = [];
  persistRuns();
  changed();
}

/* Renaming a task rewrites its history so the series stays with it. */
export function renameInHistory(oldName, newName) {
  const ok = nameKey(oldName), nk = nameKey(newName);
  if (!ok || ok === nk) return 0;
  let n = 0;
  for (const r of store.runs) {
    for (const s of r.splits) {
      if (nameKey(s.name) === ok) { s.name = newName; n++; }
    }
  }
  if (n) { persistRuns(); changed(); }
  return n;
}

/* Tag filter, applied to splits before grouping (analytics "by tag" view). */
export function runsForTag(tagKeyOrNull) {
  if (!tagKeyOrNull) return store.runs;
  return store.runs.filter((r) => r.splits.some((s) => s.tags && s.tags.some((t) => (t.color + "|" + t.name.toLowerCase()) === tagKeyOrNull)));
}

/* ---------- merged view ---------- */
const lastEnd = () => (store.runs.length ? store.runs[store.runs.length - 1].endedAt || 0 : 0);
// floor to whole seconds: the live clock would otherwise show fractions of a second as steps
const floorSec = (ms) => Math.floor(Math.max(0, ms) / 1000) * 1000;

/* The in-progress run, shaped like a stored one, for analytics without committing.
   Only the time a snapshot has not banked yet: the clock, Off-Track and per-task time are
   each "total time minus the folded part". Splits are scaled by the unbanked share, which is
   exact because everything since the last snapshot belongs to this same stretch. */
export function liveRun() {
  const fresh = freshTime();
  if (fresh <= 0) return null;
  const share = state.totalAccum > 0 ? fresh / state.totalAccum : 0;
  const splits = state.tasks
    .filter((t) => t.logHistory !== false)
    .map((t) => ({ taskId: t.id, name: t.name, est: t.est, elapsed: floorSec((t.elapsed || 0) * share), done: t.done && t.active, tags: t.tags }))
    .filter((s) => s.elapsed > 0 || (s.done && s.est > 0) || (s.done && state.totalAccum === 0));
  const endedAt = now();
  return {
    id: "__live__",
    startedAt: Math.max(lastEnd(), endedAt - fresh),
    endedAt,
    reason: "in progress",
    total: fresh,
    offTrack: floorSec((state.offTrack || 0) * share),
    splits,
    live: true,
  };
}

/* Stored history plus the run in progress. */
export function allRuns() {
  const live = liveRun();
  return live ? [...store.runs, live] : store.runs;
}

/* ---------- aggregated series, grouped by nameKey ---------- */
export function seriesByTask(runs) {
  const map = new Map();
  for (const r of runs) {
    for (const s of r.splits) {
      const key = nameKey(s.name);
      let e = map.get(key);
      if (!e) {
        e = { key, name: s.name, runs: [], total: 0, done: 0, est: s.est, tags: s.tags || [] };
        map.set(key, e);
      }
      e.name = s.name; // last spelling wins, matching the rename behavior
      e.est = s.est;
      if (s.tags && s.tags.length) e.tags = s.tags;
      e.runs.push({ runId: r.id, at: r.endedAt, reason: r.reason, elapsed: s.elapsed, est: s.est, done: s.done });
      e.total += s.elapsed;
      if (s.done) e.done++;
    }
  }
  const out = [...map.values()];
  for (const e of out) {
    const vals = e.runs.map((x) => x.elapsed).sort((a, b) => a - b);
    const n = vals.length;
    e.count = n;
    e.best = n ? vals[0] : 0;
    e.worst = n ? vals[n - 1] : 0;
    e.mean = n ? e.total / n : 0;
    e.median = n ? (n % 2 ? vals[(n - 1) / 2] : (vals[n / 2 - 1] + vals[n / 2]) / 2) : 0;
    e.diff = n ? e.mean - e.est : 0;      // how far off the estimate runs on average
    e.last = e.runs.length ? e.runs[e.runs.length - 1] : null;
    e.trend = trend(e.runs);
  }
  out.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return out;
}

/* Slope sign of the last up-to-8 runs: -1 faster, +1 slower, 0 flat/unknown. */
function trend(entries) {
  const pts = entries.slice(-8);
  if (pts.length < 2) return 0;
  const n = pts.length;
  const mx = (n - 1) / 2;
  const my = pts.reduce((s, p) => s + p.elapsed, 0) / n;
  let num = 0, den = 0;
  pts.forEach((p, i) => {
    num += (i - mx) * (p.elapsed - my);
    den += (i - mx) ** 2;
  });
  const slope = den ? num / den : 0;
  // ignore noise smaller than a second per run
  return Math.abs(slope) < 1000 ? 0 : slope > 0 ? 1 : -1;
}

/* ---------- init ---------- */
export function initRuns() {
  loadRuns();
  if (!("historyCap" in prefs)) savePrefs();
  // Cap can be changed on another device; enforce on load, not only on write.
  if (enforceCap() > 0) persistRuns();
}

/* Expose state for dev-mode raw editing. */
export const runsState = () => ({ runs: store.runs, tombstones: store.tombstones });
