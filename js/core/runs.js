// Run history: what each tracked task spent, per "appearance". Analytics reads this.
// Stored separately from the live state so a reset can never take history with it.
import { RUNS_KEY, DEFAULT_HISTORY_CAP } from "./constants.js";
import { now, uid } from "./util.js";
import { cleanTags, tagKey } from "./tagdata.js";
import { state, commit } from "./state.js";
import { prefs, savePrefs } from "../features/prefs.js";
import { setAlias, groupKey, labelFor } from "./aliases.js";

/*
 * One entry = one stored record of tracked time. There are two kinds, told apart by `kind`:
 *
 *   "run"   a stretch of tracking, e.g. between two resets or library loads (the default; data
 *           written before this existed has no `kind` and is read as one)
 *   "point" a single point saved on its own - "Reset time" on one task - which need not belong to
 *           any run. `runId` records the run it was taken from when there is one, so the point can
 *           say where it came from and that run's page can list it.
 *
 *   { id, kind, startedAt, endedAt, reason, total, offTrack, runId?,
 *     splits: [{ id, taskId, name, est, elapsed, done, tags, at? }] }
 *
 * A point saved on its own has exactly one split and its own datetime (`splits[0].at`), so points
 * are read in the order they were saved even when two land in the same second. Splits only include
 * tasks that opted into history (logHistory !== false).
 * store = { runs: [...oldest first...], tombstones: { id: deletedAt } }   (one list, both kinds)
 *
 * Every split carries its own id, so one recorded point can be edited or deleted on its own
 * without touching the other tasks that shared the run.
 */
export const store = { runs: [], tombstones: {} };

/* The in-progress run is not stored at all: its id marks the shape analytics draws for it. */
export const LIVE_ID = "__live__";
export const isLiveId = (id) => id === LIVE_ID;
export const isRun = (r) => !!r && !r.live && r.kind !== "point";
export const isPoint = (r) => !!r && r.kind === "point";
export const STORED = 2; // the saved-history schema this code writes (see migrations.js)

/* ---------- persistence ---------- */
function read() {
  try {
    const raw = JSON.parse(localStorage.getItem(RUNS_KEY));
    if (raw && Array.isArray(raw.runs)) return raw;
  } catch {}
  return null;
}

/* Splits written before schema 3 have no id: give each one its own on the way in. */
export function cleanSplit(s) {
  const out = {
    id: String(s.id || uid()),
    taskId: String(s.taskId || ""),
    name: String(s.name || "Task").slice(0, 80),
    est: Math.max(0, Number(s.est) || 0),
    elapsed: Math.max(0, Number(s.elapsed) || 0),
    done: !!s.done,
    tags: cleanTags(s.tags),
  };
  // Only a point saved on its own carries its own datetime (a run's split is dated by the run).
  if (s.at !== undefined) out.at = Number(s.at) || 0;
  return out;
}

/*
 * One stored entry. History written before `kind` existed has none: those entries are runs, and
 * anything else in them is left exactly as it was - the migration (core/migrations.js) is what
 * decides whether a record is a run or a point, not this cleaner, which runs on every load.
 */
export function cleanRun(r) {
  const out = {
    id: String(r.id || uid()),
    startedAt: Number(r.startedAt) || 0,
    endedAt: Number(r.endedAt) || 0,
    reason: String(r.reason || "manual"),
    total: Math.max(0, Number(r.total) || 0),
    offTrack: Math.max(0, Number(r.offTrack) || 0),
    splits: (Array.isArray(r.splits) ? r.splits : []).map(cleanSplit),
  };
  if (r.kind !== undefined) out.kind = r.kind === "point" ? "point" : "run";
  // A stored point may come from a run. "" / null / undefined all mean "no run".
  if (r.runId) out.runId = String(r.runId);
  return out;
}


export function loadRuns() {
  const raw = read();
  store.runs = raw ? raw.runs.map(cleanRun) : [];
  store.tombstones = (raw && raw.tombstones) || {};
  return store;
}

export function persistRuns() {
  try {
    localStorage.setItem(RUNS_KEY, JSON.stringify({ schema: STORED, runs: store.runs, tombstones: store.tombstones }));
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
    .map((t) => ({ id: uid(), taskId: t.id, name: t.name, est: t.est, elapsed: t.elapsed, done: t.done, tags: cleanTags(t.tags) }));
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
  adoptLivePoints(run);
  enforceCap();
  persistRuns();
  changed();
  return { run, fresh: true };
}

/* Manual "save this run to history" without touching the live state. */
export function captureNow(reason = "manual") {
  return snapshotRun(reason);
}

/* The stretch of live work this point would come from, if any (see liveRun). */
export const currentStretch = () => liveRun();

/*
 * Store one point on its own - the "keep this time" half of Reset time. It is its own entry
 * ("kind": "point"), so it exists whether or not the task is in a run at all, and it never
 * touches the live state or any earlier record.
 *
 *   opts.runId  the run the point came from (the run in progress when this work was logged, once
 *               the next snapshot records it), "" for none. Knowledge only: it is never folded
 *               into that run's totals, so nothing is counted twice.
 *
 * Returns { entry, split } or { error } with a sentence to show. A task that opted out of history
 * ("No history") is refused rather than silently stored: its time must not reach analytics.
 */
export function addPoint({ taskId = "", name, est = 0, elapsed = 0, done = false, tags = [], runId = "", at = now(), reason = "point" } = {}) {
  const live = taskId ? state.tasks.find((t) => t.id === String(taskId)) : null;
  if (live && live.logHistory === false) {
    return { error: `"${live.name}" is marked "No history", so its time never goes into analytics.` };
  }
  const clean = String(name || "").trim().slice(0, 80);
  if (!clean) return { error: "Pick a task first." };
  const split = cleanSplit({
    id: uid(), taskId, name: clean, est, elapsed, done, tags, at: Number(at) || now(),
  });
  const entry = {
    id: uid(),
    kind: "point",
    startedAt: split.at,
    endedAt: split.at,
    reason: String(reason || "point"),
    total: split.elapsed,
    offTrack: 0,
    ...(runId ? { runId: String(runId) } : {}),
    splits: [split],
  };
  store.runs.push(entry);
  store.runs.sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));
  enforceCap();
  persistRuns();
  changed();
  return { entry, split, run: entry };
}

function pointDates(entryOrId) {
  const entry = typeof entryOrId === "string" ? findRun(entryOrId) : entryOrId;
  if (!isPoint(entry)) return null;
  const at = entry.splits[0] && entry.splits[0].at;
  return at ? [at] : [];
}

/*
 * The points a kept point names as LIVE_ID belong to whatever run was in progress at that moment,
 * which is the run the next snapshot records. Two guards keep a point from being attached to a run
 * it cannot be part of: it must not be dated after that run ended, and it must not be older than
 * the run's own window (the run the point came from ended before this one started).
 */
function adoptLivePoints(run) {
  const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  let n = 0;
  for (const r of store.runs) {
    if (!isPoint(r) || r.runId !== LIVE_ID) continue;
    const [at] = pointDates(r);
    if (!at || at > run.endedAt) continue;
    if (run.startedAt && at < run.startedAt - 86400000) continue;
    if (!sameDay(at, run.endedAt)) continue;
    r.runId = run.id;
    n++;
  }
  return n;
}

/* Every stored point taken from one run (so a run's page can list what was kept separately). */
export function pointsOfRun(runId) {
  if (!runId) return [];
  return store.runs.filter((r) => isPoint(r) && r.runId === runId);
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

/*
 * Renaming a task no longer rewrites what was already recorded: an old point keeps the spelling
 * it had on the day it was recorded, and an alias makes both pool into one series instead.
 * Returns how many spellings were re-pointed (0 when the series was already together).
 */
export function renameInHistory(oldName, newName) {
  return setAlias(oldName, newName);
}

/* ---------- single points: the run page and the task page edit through here ---------- */

export const findRun = (id) => store.runs.find((r) => r.id === id) || null;
export function findSplit(runId, splitId) {
  const run = findRun(runId);
  return run ? run.splits.find((s) => s.id === splitId) || null : null;
}

/*
 * Keep a run's own numbers honest after a point moves. `total` is the run's whole tracked clock
 * and must never sit below the sum of its parts: Off-Track is the rest of the time.
 *
 * Two different corrections share this one function on purpose:
 *   - `shrink: false` (an *edit*) keeps the recorded clock intact. Editing 5s to 4s must not
 *     quietly rewrite how long the run lasted.
 *   - the default (a *deletion*) lets the clock follow the parts, so removing a point removes
 *     its time as if the task had never been in the run.
 */
function retotal(run, { shrink = true } = {}) {
  const timed = run.splits.reduce((s, x) => s + x.elapsed, 0);
  run.offTrack = Math.max(0, run.offTrack || 0);
  run.total = shrink ? timed + run.offTrack : Math.max(run.total || 0, timed + run.offTrack);
  if (!run.startedAt) run.startedAt = Math.max(0, (run.endedAt || 0) - run.total);
  return run;
}

/* A run with nothing recorded in it is not history: it is a leftover. */
export const isEmptyRun = (run) => !run || (!run.splits.length && !(run.offTrack > 0) && !(run.total > 0));
/* The newest recorded run: its clock is what `banked.total` refers to, so it is never swept.
   `lastKept` lets a bulk delete say which run is still the last one *after* the whole batch. */
const liveRunId = (lastKept) => (lastKept !== undefined ? lastKept : (store.runs.length ? store.runs[store.runs.length - 1].id : null));

/*
 * Drop `run` if nothing is left in it. Returns true when it was removed, so the caller can say
 * so instead of leaving the grid pointing at a page that no longer exists.
 * The last recorded run is excluded: its clock is what `banked.total` refers to, and sweeping it
 * would make the next fold think this stretch had already been banked.
 */
export function sweepIfEmpty(runId, { lastKept } = {}) {
  const run = findRun(runId);
  if (!run || !isEmptyRun(run) || runId === liveRunId(lastKept)) return false;
  store.runs = store.runs.filter((r) => r.id !== runId);
  store.tombstones[runId] = now();
  persistRuns();
  changed();
  return true;
}

/* Persist + notify. Sweeping is the caller's job: only a deletion knows whether it is about to
   empty a run, and sweeping before the split is gone would see a full run. */
function commitRun(run, opts) {
  const out = retotal(run, opts);
  persistRuns();
  changed();
  return out;
}

/*
 * Remove one recorded point. Its time leaves the run with it - the total goes down by exactly
 * the elapsed time removed, so the run reads as if that task had never been in it. A run that
 * this empties is deleted outright (see sweepIfEmpty).
 * Returns { split, runRemoved, total } so a caller can report and undo precisely.
 */
export function deleteSplit(runId, splitId, { lastKept } = {}) {
  const run = findRun(runId);
  if (!run) return null;
  const i = run.splits.findIndex((s) => s.id === splitId);
  if (i < 0) return null;
  const [gone] = run.splits.splice(i, 1);
  run.total = Math.max(0, (run.total || 0) - gone.elapsed);
  // Removing the last task leaves nothing recorded, so its leftover Off-Track goes too: the run
  // must read as if that task had never existed, not linger as an empty shell of idle time.
  if (!run.splits.length) { run.offTrack = 0; run.total = 0; }
  const totalBefore = run.total + gone.elapsed;
  commitRun(run);
  const runRemoved = sweepIfEmpty(runId, { lastKept });
  return { split: gone, runRemoved, totalBefore, runId, endedAt: run.endedAt, reason: run.reason, startedAt: run.startedAt };
}

/*
 * Put a deleted point back (the Undo action on a toast). If deleting it emptied and removed the
 * run, the run is recreated from the detail captured at delete time, so undo is lossless.
 */
export function restoreSplit(runId, split, opts = {}) {
  let run = findRun(runId);
  if (!run) {
    // The run was swept when it emptied; rebuild the shell around the point coming back.
    run = {
      id: runId, startedAt: Number(opts.startedAt) || 0, endedAt: Number(opts.endedAt) || now(),
      reason: String(opts.reason || "manual"), total: 0, offTrack: 0, splits: [],
    };
    store.runs.push(run);
    store.runs.sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));
    delete store.tombstones[runId];
  }
  if (!split || run.splits.some((s) => s.id === split.id)) return null;
  run.splits.push(cleanSplit(split));
  run.total = (run.total || 0) + (split.elapsed || 0);
  retotal(run, { shrink: false });
  persistRuns();
  changed();
  return run;
}

/* Edit one recorded point. Unknown keys are ignored; numbers are cleaned like a fresh capture. */
export function updateSplit(runId, splitId, patch = {}) {
  const s = findSplit(runId, splitId);
  if (!s) return null;
  if ("name" in patch) {
    const clean = String(patch.name || "").trim().slice(0, 80);
    // A blank name would silently drop the point out of every series, so keep the old one.
    if (clean) s.name = clean;
  }
  if ("est" in patch) s.est = Math.max(0, Number(patch.est) || 0);
  if ("elapsed" in patch) s.elapsed = Math.max(0, Number(patch.elapsed) || 0);
  if ("done" in patch) s.done = !!patch.done;
  if ("tags" in patch) s.tags = cleanTags(patch.tags);
  commitRun(findRun(runId), { shrink: false });
  return s;
}

/* Move the run's Off-Track bucket by a delta (never below zero). */
export function setRunOffTrack(runId, offTrack) {
  const run = findRun(runId);
  if (!run) return null;
  run.offTrack = Math.max(0, Number(offTrack) || 0);
  commitRun(run);
  return run;
}

/*
 * Re-date a run (dev editing). The run keeps its place in time: `startedAt` slides with it, so
 * a corrected timestamp does not turn a 20-minute run into a 9-hour one.
 */
export function setRunEndedAt(runId, endedAt) {
  const run = findRun(runId);
  if (!run) return null;
  const next = Number(endedAt) || 0;
  const shift = next - (run.endedAt || 0);
  run.endedAt = next;
  if (run.startedAt) run.startedAt = Math.max(0, run.startedAt + shift);
  persistRuns();
  changed();
  return run;
}

/* ---------- whole runs (dev editing) ---------- */

/*
 * Start a new empty run at `endedAt`. An empty run does not survive on its own (see sweepIfEmpty),
 * so the caller adds at least one point immediately; `createRun` only puts the shell in place and
 * reports the id. `reason` is a plain string so old data keeps working.
 */
export function createRun({ endedAt = now(), reason = "manual" } = {}) {
  const stamp = Number(endedAt) || now();
  const run = {
    id: uid(), startedAt: stamp, endedAt: stamp, reason: String(reason || "manual"),
    total: 0, offTrack: 0, splits: [],
  };
  store.runs.push(run);
  store.runs.sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));
  persistRuns();
  changed();
  return run;
}

/* Run reasons the UI offers for a hand-made run, newest first, without duplicates. */
export function knownReasons() {
  const seen = new Set();
  for (const r of [...store.runs].reverse()) {
    const reason = String(r.reason || "").trim();
    if (reason && reason !== "in progress") seen.add(reason);
  }
  return [...seen];
}

/*
 * Add a point to an existing run. `name` must not already be in that run - one split per task
 * per run is what makes "how often did I do this" mean anything, so a duplicate is refused
 * rather than quietly merged.
 *   Returns { split } on success, { error } with a sentence the UI can show on refusal.
 */
export function addSplit(runId, { name, est = 0, elapsed = 0, done = false, tags = [], taskId = "" } = {}) {
  const run = findRun(runId);
  if (!run) return { error: "That run no longer exists." };
  const clean = String(name || "").trim().slice(0, 80);
  if (!clean) return { error: "Pick a task first." };
  const key = groupKey(clean);
  if (run.splits.some((s) => groupKey(s.name) === key)) {
    return { error: `"${clean}" is already in this run. A run holds at most one point per task.` };
  }
  const split = cleanSplit({ id: uid(), taskId, name: clean, est, elapsed, done, tags });
  run.splits.push(split);
  commitRun(run);
  return { split, run };
}

/*
 * Remove every recorded point of one task (`key` is its groupKey). This is the task page's
 * "delete all data": each point leaves its run the same way a single delete would, so the runs
 * that only held this task disappear and the ones that shared it just get smaller.
 * Returns the removed points plus what it took with it, enough to describe the outcome.
 */
export function deleteEveryPointFor(key) {
  const k = String(key || "");
  // Sweep the whole batch against the same "newest run" floor, or removing points from the
  // second-to-last run would make it look like the newest one halfway through.
  const lastKept = store.runs.length ? store.runs[store.runs.length - 1].id : null;
  const removed = [];
  const touchedRuns = new Set();
  for (const run of [...store.runs]) {
    for (const s of run.splits.filter((x) => groupKey(x.name) === k)) {
      const res = deleteSplit(run.id, s.id, { lastKept });
      if (res) { removed.push(res); touchedRuns.add(run.id); }
    }
  }
  const runsRemoved = [...touchedRuns].filter((id) => !findRun(id)).length;
  return { removed, runsTouched: touchedRuns.size, runsRemoved, elapsed: removed.reduce((s, r) => s + r.split.elapsed, 0) };
}

/* Name -> the live spelling and blueprint to prefill an "add a point" form. */
export function blueprintFor(name) {
  const k = groupKey(name);
  const live = state.tasks.find((t) => groupKey(t.name) === k);
  if (live) return { name: live.name, est: live.est, tags: cleanTags(live.tags), taskId: live.id };
  for (let i = store.runs.length - 1; i >= 0; i--) {
    const s = store.runs[i].splits.find((x) => groupKey(x.name) === k);
    if (s) return { name: s.name, est: s.est, tags: cleanTags(s.tags), taskId: s.taskId };
  }
  return { name: String(name || ""), est: 0, tags: [], taskId: "" };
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
    .map((t) => ({ id: "__live__:" + t.id, taskId: t.id, name: t.name, est: t.est, elapsed: floorSec((t.elapsed || 0) * share), done: t.done && t.active, tags: t.tags }))
    .filter((s) => s.elapsed > 0 || (s.done && s.est > 0) || (s.done && state.totalAccum === 0));
  const endedAt = now();
  return {
    id: LIVE_ID,
    kind: "run",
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

/* ---------- aggregated series, grouped by task identity (see aliases.js) ---------- */
export function seriesByTask(runs) {
  const map = new Map();
  for (const r of runs) {
    for (const s of r.splits) {
      const key = groupKey(s.name);
      let e = map.get(key);
      if (!e) {
        e = { key, name: s.name, runs: [], total: 0, done: 0, est: s.est, tags: s.tags || [], spellings: new Set() };
        map.set(key, e);
      }
      e.name = s.name; // last spelling wins; an alias keeps the older ones in the same series
      e.spellings.add(s.name);
      e.est = s.est;
      if (s.tags && s.tags.length) e.tags = s.tags;
      e.runs.push({ runId: r.id, splitId: s.id, at: r.endedAt, reason: r.reason, elapsed: s.elapsed, est: s.est, done: s.done });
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
    // A rename gives the series its current name even when every point predates it, and the
    // spellings those points still carry are reported so the numbers never look unexplained.
    e.name = labelFor(e.key, e.name);
    e.formerNames = [...e.spellings].filter((x) => x !== e.name);
    delete e.spellings;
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

/* ---------- moving points between tasks (analytics editing) ----------
 *
 * A point is one fact: "on this run, this task took this long". Moving a point to another task
 * therefore has three possible outcomes in one run:
 *
 *   - the target has no point there            -> the point just changes identity
 *   - the target already has a point from the
 *     same run (a duplicate)                   -> the two are averaged into one point
 *   - the target already has one and the user
 *     asked for keep: true                     -> nothing is merged; the caller keeps the point
 *
 * A run holds at most one point per task, so adopting a point on top of an existing one has to
 * average - otherwise "how long did this take" would silently count twice in the same run.
 */
const avg2 = (x, y) => Math.round(((Number(x) || 0) + (Number(y) || 0)) / 2);
const mergeTags = (a, b) => cleanTags([...(a || []), ...(b || [])]);

/*
 * Give one recorded point another identity. `taskId` is only used when the point becomes a brand
 * new series (a split); an existing series keeps its own link to the live task.
 *   opts.keep - never merge: report the collision so the caller can ask instead
 * Returns { ok, updated, merged, conflict, split, run } (see the cases above).
 */
export function moveSplit(runId, splitId, opts = {}) {
  const { name, tags, taskId, keep = false } = opts;
  const run = findRun(runId);
  if (!run) return { ok: false, error: "That run no longer exists." };
  const s = run.splits.find((x) => x.id === splitId);
  if (!s) return { ok: false, error: "That point no longer exists." };
  const clean = String(name || "").trim().slice(0, 80);
  if (!clean) return { ok: false, error: "Pick a task first." };
  const key = groupKey(clean);
  if (groupKey(s.name) === key) return { ok: false, error: `That point is already "${s.name}".` };
  const twin = run.splits.find((x) => x.id !== s.id && groupKey(x.name) === key);
  if (twin && keep) return { ok: false, conflict: true, twin, split: s, run };

  // Estimate and time given by the caller win over what the point carried.
  const elapsed = opts.elapsed !== undefined ? Math.max(0, Number(opts.elapsed) || 0) : s.elapsed;
  const est = opts.est !== undefined ? Math.max(0, Number(opts.est) || 0) : s.est;
  if (twin) {
    // Average the pair into one point; Off-Track inherited from the run stays where it is.
    twin.elapsed = avg2(twin.elapsed, elapsed);
    twin.est = avg2(twin.est, est);
    twin.done = !!(twin.done || s.done);
    if (tags !== undefined) twin.tags = mergeTags(tags, twin.tags);
    run.splits = run.splits.filter((x) => x.id !== s.id);
    commitRun(run, { shrink: false });
    return { ok: true, updated: true, merged: true, from: s.name, to: twin.name, split: twin, run };
  }

  const from = s.name;
  s.name = clean;
  s.est = est;
  s.elapsed = elapsed;
  if (tags !== undefined) s.tags = cleanTags(tags);
  if (taskId !== undefined && taskId) s.taskId = String(taskId);
  commitRun(run, { shrink: false });
  return { ok: true, updated: true, merged: false, from, to: s.name, split: s, run };
}

/*
 * Move every recorded point of one task to another, across all history - "merge two tasks in
 * analytics". Points that land on the same run as the target (a duplicate) are averaged into one.
 * Returns { moved, merged, runsTouched, breakdown } where breakdown is per source:
 *   [{ from, to, moved, merged }], so the UI can say exactly what happened.
 */
export function mergeTaskPoints(fromNames, toName) {
  const to = String(toName || "").trim();
  const sources = [...new Set((fromNames || []).map((n) => String(n || "")).filter((n) => n && groupKey(n) !== groupKey(to)))];
  if (!to || !sources.length) return { moved: 0, merged: 0, runsTouched: 0, breakdown: [] };
  const isSource = new Set(sources);
  let moved = 0, merged = 0;
  const runsTouched = new Set();
  const breakdown = sources.map((s) => ({ from: s, to, moved: 0, merged: 0 }));
  const byFrom = new Map(breakdown.map((b) => [b.from, b]));

  for (const run of [...store.runs]) {
    const hits = run.splits.filter((s) => isSource.has(s.name));
    if (!hits.length) continue;
    runsTouched.add(run.id);
    for (const s of hits) {
      const twin = run.splits.find((x) => x.id !== s.id && groupKey(x.name) === groupKey(to));
      if (twin) {
        // Same run, same target: the two numbers are one answer, so it is their average.
        twin.elapsed = avg2(twin.elapsed, s.elapsed);
        twin.est = avg2(twin.est, s.est);
        twin.done = !!(twin.done || s.done);
        twin.tags = mergeTags(twin.tags, s.tags);
        run.splits = run.splits.filter((x) => x.id !== s.id);
        merged++;
        const b = byFrom.get(s.name);
        if (b) b.merged++;
      } else {
        const b = byFrom.get(s.name);
        s.name = to;
        moved++;
        if (b) b.moved++;
      }
    }
    // A run without the target task has no est/tag story for it; take it from the point moving in.
    const movedIn = run.splits.filter((x) => groupKey(x.name) === groupKey(to));
    if (movedIn.length > 1) {
      // Defensive: a hand-edited file could already hold two points for one task.
      for (const extra of movedIn.slice(1)) {
        const first = movedIn[0];
        first.elapsed = avg2(first.elapsed, extra.elapsed);
        first.est = avg2(first.est, extra.est);
        first.done = !!(first.done || extra.done);
        first.tags = mergeTags(first.tags, extra.tags);
        run.splits = run.splits.filter((x) => x.id !== extra.id);
        merged++;
      }
    }
    commitRun(run, { shrink: false });
  }
  return { moved, merged, runsTouched: runsTouched.size, breakdown };
}

/*
 * "Split a point out into its own task": remove the point from the run it was in (its time leaves
 * with it, exactly like deleteSplit) and put it into a run of its own, minted at the old run's
 * end. Returns { split, fromRunId, fromRunRemoved, newRun } - enough to describe and to undo.
 */
export function splitPointToTask(runId, splitId, { name, lastKept } = {}) {
  const run = findRun(runId);
  if (!run) return { error: "That run no longer exists." };
  const s = run.splits.find((x) => x.id === splitId);
  if (!s) return { error: "That point no longer exists." };
  const clean = String(name || s.name).trim().slice(0, 80) || s.name;
  const info = deleteSplit(runId, splitId, { lastKept });
  if (!info) return { error: "Could not move that point." };
  const fresh = createRun({ endedAt: info.endedAt || now(), reason: "split" });
  const point = cleanSplit({ ...info.split, id: uid(), name: clean });
  fresh.splits.push(point);
  commitRun(fresh, { shrink: false });
  return { ok: true, split: point, fromRunId: runId, fromRunRemoved: info.runRemoved, newRun: fresh, removed: info };
}

/*
 * Put history back the way it was before a move / merge / split. `snapshot` is what
 * snapshotHistory() took: every touched run's shape, plus any run that was minted by a split.
 * Undo has to restore whole records (a merge rewrites the target point's own number), so this is
 * a wholesale restore of the runs the operation touched - nothing else in history is touched.
 */
export function snapshotHistory() {
  return {
    runs: store.runs.map((r) => cleanRun(JSON.parse(JSON.stringify(r)))),
    tombstones: { ...store.tombstones },
  };
}

export function restoreHistory(snap) {
  if (!snap) return false;
  store.runs = snap.runs.map((r) => cleanRun(JSON.parse(JSON.stringify(r))));
  store.tombstones = { ...snap.tombstones };
  persistRuns();
  changed();
  return true;
}
