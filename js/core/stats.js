// Analytics math: time windows, bucketing, filtering, grouping and the numbers the charts draw.
// Pure functions only (no DOM, no state) so the charts, the numbers and the exports
// all read from the same answers.
import { fmtLong } from "./time.js";
import { tagKey } from "./tagdata.js";
import { seriesByTask } from "./runs.js";
import { groupKey, labelFor } from "./aliases.js";

/* ---------- timeframes ---------- */
export const TIMEFRAMES = [
  { id: "all", label: "All time" },
  { id: "today", label: "Today" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "90d", label: "90 days" },
  { id: "month", label: "This month" },
  { id: "lastmonth", label: "Last month" },
  { id: "year", label: "This year" },
  { id: "custom", label: "Custom range" },
];

export const isTimeframe = (id) => TIMEFRAMES.some((t) => t.id === id);

const DAY = 86400000;
const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const monthStart = (ms) => { const d = new Date(ms); d.setMonth(d.getMonth(), 1); d.setHours(0, 0, 0, 0); return d.getTime(); };

/* Resolve a timeframe id into [from, to) epoch ms. `to` is exclusive; 0 means no bound.
   Rolling windows include today (e.g. "7 days" = today plus the six days before). */
export function rangeFor(id, nowMs = Date.now(), custom = {}) {
  const today = startOfDay(nowMs);
  switch (id) {
    case "today": return [today, today + DAY];
    case "7d": return [today - 6 * DAY, today + DAY];
    case "30d": return [today - 29 * DAY, today + DAY];
    case "90d": return [today - 89 * DAY, today + DAY];
    case "month": return [monthStart(nowMs), 0];
    case "lastmonth": { const m = new Date(monthStart(nowMs)); m.setMonth(m.getMonth() - 1); return [m.getTime(), monthStart(nowMs)]; }
    case "year": { const d = new Date(nowMs); d.setMonth(0, 1); d.setHours(0, 0, 0, 0); return [d.getTime(), 0]; }
    case "custom": {
      const a = custom.from ? startOfDay(Date.parse(custom.from)) : 0;
      const b = custom.to ? startOfDay(Date.parse(custom.to)) + DAY : 0;
      return [Number.isFinite(a) ? a : 0, Number.isFinite(b) ? b : 0];
    }
    case "all":
    default: return [0, 0];
  }
}

/* Human label for the active window, e.g. "20 Oct – 5 Nov". */
export function rangeLabel(id, [from, to], nowMs = Date.now()) {
  const f = (ms) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  if (id === "all") return "All history";
  if (id === "today") return "Today";
  if (id === "month") return new Date(nowMs).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  if (id === "lastmonth") { const d = new Date(monthStart(nowMs)); d.setMonth(d.getMonth() - 1); return d.toLocaleDateString(undefined, { month: "long", year: "numeric" }); }
  if (id === "year") return `January – ${f(nowMs)}`;
  const last = to ? f(to - DAY) : f(nowMs);
  return `${f(from)} – ${last}`;
}

/* Daily buckets, so the trend chart can look at every day instead of only days with runs. */
export const dayBars = (ms) => Math.round(ms / DAY);
export function startOfDayBars(bars) {
  const d = new Date(bars * DAY);
  d.setHours(0, 0, 0, 0);
  return Math.round(d.getTime() / DAY);
}
export function bucketsBetween(fromBars, toBars) {
  const a = startOfDayBars(fromBars), b = startOfDayBars(toBars);
  if (b <= a) return [];
  const out = [];
  for (let k = a; k < b; k++) out.push({ bars: k, start: k * DAY, end: (k + 1) * DAY });
  return out;
}
const bucketLabel = (bars) => new Date(bars * DAY).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
export function bucketsLabel(buckets) {
  if (!buckets.length) return "";
  const a = buckets[0], b = buckets[buckets.length - 1];
  return a.bars === b.bars ? bucketLabel(a.bars) : `${bucketLabel(a.bars)} – ${bucketLabel(b.bars)}`;
}

/* ---------- formatting helpers ---------- */
/* Axis tick label. Ticks land on round values from the 1-2-5 ladder (see niceTicks), so this
   prints them the way a stopwatch would: "0", "45s", "3:00" (3 min), "1:20:00" (1 h 20 min).
   Two-digit units always follow a colon, so a tick can never be misread as h:mm.
   `shortScale` is set by the chart when its ticks are at most 5 minutes apart. */
export function fmtAxis(ms, shortScale = false) {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (!sec) return "0";
  if (shortScale && sec < 60) return `${sec}s`;
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), r = sec % 60;
  if (h) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  return `${m}:${String(r).padStart(2, "0")}`;
}
export const fmtMinutes = (ms) => {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
};
/* Short change label: "+12%", "−8%", or "new". `inv` = lower is better (format as such). */
export function fmtChange(ratio) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return null;
  const p = Math.round(ratio * 100);
  if (p === 0) return "0%";
  return `${p > 0 ? "+" : "−"}${Math.abs(p)}%`;
}
export const fmtSigned = (ms) => (ms > 0 ? "+" : ms < 0 ? "−" : "") + fmtLong(Math.abs(ms));

/* ---------- run filtering ---------- */
/* Keep runs whose end falls inside [from, to). A run still in progress belongs at "now". */
export function runsInRange(runs, [from, to], nowMs = Date.now()) {
  if (!from && !to) return runs.slice();
  return runs.filter((r) => {
    const at = r.endedAt || nowMs;
    return (!from || at >= from) && (!to || at < to);
  });
}

/* A task series is identified by name, resolved through the rename aliases (core/aliases.js),
   so an older spelling keeps pooling into the task the user renamed it to. */
export const splitKey = (s) => groupKey(s.name);

/* When a stored entry happened: a point saved on its own carries its own time, a run the moment
   it closed, the run in progress "now". */
export const entryAt = (r, s, nowMs = Date.now()) =>
  (r.kind === "point" && ((s && s.at) || r.endedAt)) || r.endedAt || nowMs;

/* Project entries down to the splits that pass `keep`, keeping only what stats need. A point
   saved on its own keeps its "point" kind, so pages that list runs can leave it out. */
function project(runs, keep) {
  const out = [];
  for (const r of runs) {
    const splits = r.splits.filter(keep);
    if (!splits.length) continue;
    // Points saved on their own are dated one by one (see taskStats): each gets its actual time,
    // so a week of single points is not drawn as one spike on the day of the last save.
    const stamp = (s) => (r.kind === "point" && s.at) || r.endedAt;
    out.push({
      id: r.id, kind: r.kind, endedAt: r.endedAt, startedAt: r.startedAt, reason: r.reason,
      live: !!r.live, offTrack: r.offTrack || 0, total: r.total,
      splits: r.kind === "point" ? splits.map((s) => ({ ...s, _at: stamp(s) })) : splits,
    });
  }
  return out;
}

/* One entry's place on a time chart. */
const splitAt = (r, s, nowMs) => s._at || r.endedAt || nowMs;
/* The number of "runs" in an entry: a saved point is not a run, it is one point. */
const runWeight = (r) => (r.kind === "point" ? 0 : 1);

/* ---------- comparisons (KPI nudges) ---------- */
export function mean(vals) { return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0; }
export function median(sorted) {
  const n = sorted.length;
  if (!n) return 0;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

/*
 * Compare two sets of runs on a metric derived from each split, e.g. how slow a task ran
 * against its estimate. Returns { now, prev, change } where change is a ratio (0.12 = +12%).
 */
export function compareRuns(curRuns, prevRuns, derive, label = "vs estimate") {
  const nums = (runs) => {
    const out = [];
    for (const r of runs) for (const s of r.splits) {
      const d = derive(s);
      if (d && Number.isFinite(d.n)) out.push(d.n);
    }
    return out;
  };
  const now = nums(curRuns), prev = nums(prevRuns);
  const change = prev.length && mean(prev) !== 0 ? (mean(now) - mean(prev)) / Math.abs(mean(prev)) : null;
  return { now, prev, change, label };
}

/* Length of a window in days; 0 when it is open-ended. */
export function spanDays(from, to, nowMs = Date.now()) {
  if (!from) return 0;
  return Math.max(1, Math.ceil(((to || nowMs + DAY) - from) / DAY));
}

/* How many distinct days inside the window had any tracked hand at all. */
export function activeDays(runs, nowMs = Date.now()) {
  const days = new Set();
  for (const r of runs) {
    if (r.kind === "point") for (const s of r.splits) days.add(dayBars(splitAt(r, s, nowMs)));
    else days.add(dayBars(r.endedAt || nowMs));
  }
  return days.size;
}

/* Typical signed miss against the estimate, e.g. "+2:14 per task". */
export function avgMiss(runs) {
  const ratios = [];
  for (const r of runs) for (const s of r.splits) if (s.est > 0) ratios.push(s.elapsed / s.est - 1);
  return ratios.length ? mean(ratios) : null;
}

/* ---------- main entry: everything the analytics screen needs, in one pass ---------- */
/*
 * opts: { runs, timeframe, customRange, tagKeys, nowMs }
 * All runs (stored + the one in progress, see runs.js allRuns) go in; this returns:
 *   { current, previous, ranges, label, timeframe }
 * where each window is { runs, tasks, trend, tags, kpis, timed, off, hasLive, empty }.
 * `previous` is null for All time (there is nothing before "everything").
 * Everything here describes the whole window; search and sort narrow the *task list* in the
 * analytics UI, so looking for one task can never make the headline numbers disagree.
 */
export function computeAnalytics(opts) {
  const nowMs = opts.nowMs || Date.now();
  const [from, to] = rangeFor(opts.timeframe, nowMs, opts.customRange || {});
  const ranges = { current: [from, to], previous: previousRange(opts.timeframe, nowMs) };
  return {
    ranges,
    timeframe: opts.timeframe,
    current: windowStats(opts.runs, ranges.current, opts, nowMs),
    previous: ranges.previous ? windowStats(opts.runs, ranges.previous, opts, nowMs) : null,
    label: rangeLabel(opts.timeframe, ranges.current, nowMs),
    nowMs,
  };
}

/* The equal-length window just before the current one (for "vs previous"). */
export function previousRange(id, nowMs = Date.now()) {
  const [from, to] = rangeFor(id, nowMs);
  if (!from) return null;
  const end = to || nowMs;
  const span = end - from;
  if (span <= 0) return null;
  return [from - span, from];
}

export function windowStats(all, [from, to], opts, nowMs) {
  const wanted = new Set(opts.tagKeys || []);
  const runs = runsInRange(all, [from, to], nowMs);
  const kept = project(runs, (s) => !wanted.size || (s.tags || []).some((t) => wanted.has(tagKey(t))));

  const off = kept.reduce((s, r) => s + (r.offTrack || 0), 0);
  const splits = kept.flatMap((r) => r.splits);
  const timed = splits.reduce((s, x) => s + x.elapsed, 0);

  const taskRows = taskStats(kept, nowMs);
  const trend = trendBuckets(kept, [from, to], nowMs);
  const tags = tagGroups(kept);

  const acc = accuracy(kept);
  const days = activeDays(kept, nowMs);
  const kpis = {
    time: { total: timed, offTrack: off },
    tasks: { count: taskRows.length },
    runs: { count: kept.filter((r) => !r.live).reduce((n, r) => n + runWeight(r), 0) },
    finished: { done: splits.filter((s) => s.done).length, of: splits.length },
    accuracy: acc,
    active: days,
    activeOf: spanDays(from, to, nowMs),
    avgPerRun: splits.length ? timed / splits.length : 0,
    offShare: timed + off > 0 ? off / (timed + off) : null,
  };

  return {
    from, to,
    runs: kept,
    hasLive: kept.some((r) => r.live),
    timed, off,
    tasks: taskRows,
    trend,
    tags,
    kpis,
    empty: !kept.length,
  };
}

/* ---------- per task ---------- */
function taskStats(runs, nowMs) {
  const map = new Map();
  for (const r of runs) {
    for (const s of r.splits) {
      const key = splitKey(s);
      // A point saved on its own is dated by itself; a run's split by the run it closed in.
      const at = (r.kind === "point" && s.at) || r.endedAt || nowMs;
      let e = map.get(key);
      if (!e) {
        e = { key, name: s.name, runs: [], tags: s.tags || [], done: 0, est: s.est, lastAt: 0, spellings: new Set() };
        map.set(key, e);
      }
      e.name = s.name;
      e.spellings.add(s.name);
      if (s.tags && s.tags.length) e.tags = s.tags;
      e.est = s.est;
      if (at >= e.lastAt) { e.lastAt = at; e.lastEst = s.est; }
      e.runs.push({ at, value: s.elapsed, est: s.est, done: !!s.done, runId: r.id, splitId: s.id, live: !!r.live, tags: s.tags || [] });
      if (s.done) e.done++;
    }
  }
  const out = [...map.values()];
  for (const e of out) {
    // The rename's spelling wins over the last point's, so a renamed task reads as its live name.
    e.name = labelFor(e.key, e.name);
    e.formerNames = [...e.spellings].filter((x) => x !== e.name);
    delete e.spellings;
    e.runs.sort((a, b) => a.at - b.at || (a.live ? 1 : 0) - (b.live ? 1 : 0));
    const vals = e.runs.map((x) => x.value).sort((a, b) => a - b);
    e.count = vals.length;
    e.total = vals.reduce((a, b) => a + b, 0);
    e.best = vals[0] || 0;
    e.worst = vals[vals.length - 1] || 0;
    e.mean = e.total / e.count;
    e.median = median(vals);
    e.est = e.lastEst || e.est;
    e.diff = e.mean - e.est;
    e.vsEst = e.est > 0 ? e.mean / e.est : null;
    e.score = e.vsEst === null ? 0 : e.total / e.est; // estimate-adjusted total for the "estimate" ranking
    e.slope = slope(e.runs.map((x) => x.value));
    // A run that finished under par is the "personal best" story; unfinished runs still count for time.
    e.last = e.runs[e.runs.length - 1] || null;
    e.first = e.runs[0] || null;
  }
  out.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return out;
}

/* Charts and exports group by task *name* (renameInHistory keeps names in sync). */
export const groupByTask = seriesByTask;

/* Least-squares slope in ms per run (meaningful only with 2+ points). */
export function slope(vals) {
  const n = vals.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  const my = mean(vals);
  let num = 0, den = 0;
  vals.forEach((v, i) => { num += (i - mx) * (v - my); den += (i - mx) ** 2; });
  return den ? num / den : 0;
}

/* ---------- estimate accuracy ---------- */
function accuracy(runs) {
  const errs = [];
  let over = 0, under = 0;
  for (const r of runs) {
    for (const s of r.splits) {
      if (!s.est) continue;
      const ratio = s.elapsed / s.est;
      errs.push(ratio);
      if (ratio > 1) over++; else under++;
    }
  }
  if (!errs.length) return null;
  const avgAbs = mean(errs.map((x) => Math.abs(x - 1)));
  return {
    avgAbs,
    signed: mean(errs.map((x) => x - 1)), // typical direction: + slower, - faster
    over, under, n: errs.length,
    onTime: errs.filter((x) => Math.abs(x - 1) <= 0.1).length,
  };
}

/* ---------- trend (one point per day) ---------- */
export function trendBuckets(runs, [from, to], nowMs = Date.now()) {
  const byDay = new Map();
  let lo = Infinity, hi = -Infinity;
  for (const r of runs) {
    // A point saved on its own lands on the day it was saved, whatever day its run ended.
    const per = r.kind === "point"
      ? r.splits.map((s) => ({ at: splitAt(r, s, nowMs), list: [s], off: 0 }))
      : [{ at: r.endedAt || nowMs, list: r.splits, off: r.offTrack || 0 }];
    for (const { at, list, off } of per) {
      lo = Math.min(lo, at); hi = Math.max(hi, at);
      const k = dayBars(at);
      const b = byDay.get(k) || { bars: k, start: k * DAY, end: (k + 1) * DAY, splits: 0, tasks: 0, offTrack: 0, finished: 0 };
      b.tasks += list.length;
      b.splits += list.reduce((a, s) => a + s.elapsed, 0);
      b.offTrack += off;
      b.finished += list.filter((s) => s.done).length;
      byDay.set(k, b);
    }
  }
  if (!isFinite(lo)) {
    // Nothing in the window: still show the days it covers, so the chart keeps its shape.
    lo = from || nowMs; hi = (to ? to - 1 : nowMs);
  }
  // Bucket count is capped: a chart needs to stay legible, so very long windows are summed per bucket.
  const MAX = 120;
  const startBars = from ? dayBars(from) : Math.min(dayBars(lo), dayBars(nowMs - 29 * DAY));
  const endBars = to ? dayBars(to - 1) : Math.max(dayBars(nowMs), dayBars(hi));
  const spanDays = Math.max(1, endBars - startBars + 1);
  const size = Math.ceil(spanDays / MAX) || 1;
  const out = [];
  for (let k = startBars; k <= endBars; k += size) {
    let agg = null;
    for (let j = k; j < Math.min(k + size, endBars + 1); j++) {
      const b = byDay.get(j);
      if (!b) continue;
      if (!agg) agg = { bars: j, start: j * DAY, end: (j + 1) * DAY, splits: 0, tasks: 0, offTrack: 0, finished: 0 };
      agg.tasks += b.tasks;
      agg.splits += b.splits;
      agg.offTrack += b.offTrack;
      agg.finished += b.finished;
    }
    if (!agg) agg = { bars: k, start: k * DAY, end: (k + size) * DAY, splits: 0, tasks: 0, offTrack: 0, finished: 0 };
    agg.end = (k + size) * DAY;
    out.push(agg);
  }
  return out;
}

/* ---------- tags ---------- */
/* Split time per tag. Untagged time is its own slice so the shares add up to 100%. */
export function tagGroups(runs) {
  const map = new Map();
  for (const r of runs) {
    for (const s of r.splits) {
      const list = s.tags && s.tags.length ? s.tags : [{ color: "", name: "" }];
      // Time is split evenly between a split's tags, so a two-tag task is not counted twice.
      const share = s.elapsed / list.length;
      for (const t of list) {
        const key = t.color ? t.color + "|" + String(t.name).toLowerCase() : "__none__";
        const e = map.get(key) || { key, color: t.color || "", name: t.name || "Untagged", total: 0, tasks: new Set(), splits: 0 };
        e.total += share; e.tasks.add(s.name); e.splits++;
        map.set(key, e);
      }
    }
  }
  // Untagged goes last on ties, but a big untagged slice must still be visible.
  return [...map.values()].map((e) => ({ ...e, tasks: e.tasks.size })).filter((e) => e.total > 0 || e.key === "__none__")
    .sort((a, b) => b.total - a.total || (a.key === "__none__") - (b.key === "__none__"));
}

/* ---------- insight lines ---------- */
/* Plain-language notes: what changed, what's worth a look. No prose when there is nothing to say. */
export function insights(cur, prev, label) {
  const notes = [];
  if (!cur || cur.empty) return notes;
  const t = cur.kpis.time.total;
  if (t > 0) {
    const top = cur.tasks[0];
    if (top && top.total / t >= 0.35) notes.push(`**${top.name}** took ${Math.round((top.total / t) * 100)}% of tracked time.`);
    const offShare = cur.kpis.offShare;
    if (offShare !== null && offShare >= 0.15) notes.push(`**${Math.round(offShare * 100)}%** went to Off-Track.`);
    const acc = cur.kpis.accuracy;
    if (acc && acc.n >= 3) notes.push(acc.avgAbs <= 0.1 ? `Estimates are holding up: average miss **${Math.round(acc.avgAbs * 100)}%**.` : `Estimates miss by **${Math.round(acc.avgAbs * 100)}%** on average.`);
    const faster = cur.tasks.filter((e) => e.count >= 3 && e.slope < -1000).sort((a, b) => a.slope - b.slope)[0];
    if (faster) notes.push(`**${faster.name}** is trending faster across runs.`);
    const slower = cur.tasks.filter((e) => e.count >= 3 && e.slope > 1000).sort((a, b) => b.slope - a.slope)[0];
    if (slower) notes.push(`**${slower.name}** is trending slower across runs.`);
  }
  if (prev && prev.kpis.time.total > 0) {
    const d = (cur.kpis.time.total - prev.kpis.time.total) / prev.kpis.time.total;
    if (Math.abs(d) >= 0.2) notes.push(`Tracked time is **${d > 0 ? "up" : "down"} ${Math.abs(Math.round(d * 100))}%** on the previous stretch.`);
  }
  return notes.slice(0, 4);
}

/* Split a markdown-bold-ish note into tokens so the UI can style **emphasis** without innerHTML. */
export function noteParts(note) {
  return String(note).split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((p) =>
    p.startsWith("**") && p.endsWith("**") ? { strong: true, text: p.slice(2, -2) } : { strong: false, text: p });
}

/* ---------- sorting the task chart ---------- */
export const TASK_SORTS = [
  { id: "total", label: "Total time" },
  { id: "mean", label: "Average per run" },
  { id: "last", label: "Last run" },
  { id: "count", label: "Times done" },
  { id: "best", label: "Best time" },
  { id: "accuracy", label: "Estimate accuracy" },
  { id: "name", label: "Name" },
];

/* What the per-task chart measures. Add one here + a branch in taskMetric() (analytics.js). */
export const CHART_TARGETS = [
  { id: "total", label: "Total time" },
  { id: "mean", label: "Average per run" },
  { id: "last", label: "Last run" },
  { id: "best", label: "Best time" },
];

export function sortTasks(rows, sortId) {
  const out = rows.slice();
  switch (sortId) {
    case "mean": out.sort((a, b) => b.mean - a.mean || a.name.localeCompare(b.name)); break;
    case "last": out.sort((a, b) => (b.last ? b.last.value : 0) - (a.last ? a.last.value : 0) || a.name.localeCompare(b.name)); break;
    case "count": out.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)); break;
    case "best": out.sort((a, b) => a.best - b.best || a.name.localeCompare(b.name)); break;
    case "accuracy": out.sort((a, b) => (b.vsEst ?? 0) - (a.vsEst ?? 0) || a.name.localeCompare(b.name)); break;
    case "name": out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })); break;
    case "total":
    default: out.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  }
  return out;
}

export const valueFor = (row, metric) =>
  metric === "mean" ? row.mean : metric === "last" ? (row.last ? row.last.value : 0) : metric === "best" ? row.best : row.total;


/* ---------- activity shape: when in the day the tracking happens ---------- */
/* 24 buckets, one per local hour, summed over the window. */
export function hourHistogram(runs, nowMs = Date.now()) {
  const hours = Array.from({ length: 24 }, (_, h) => ({ h, value: 0, tips: 0, live: 0 }));
  const add = (at, value, tips) => {
    const h = new Date(at).getHours();
    hours[h].value += value;
    hours[h].tips += tips;
  };
  for (const r of runs) {
    if (r.kind === "point") for (const s of r.splits) add(splitAt(r, s, nowMs), s.elapsed, 1);
    else add(r.endedAt || nowMs, r.splits.reduce((a, s) => a + s.elapsed, 0), r.splits.length);
    if (r.live) hours[new Date(r.endedAt || nowMs).getHours()].live = 1;
  }
  return hours;
}

export const hourLabel = (h) => `${String(h).padStart(2, "0")}:00`;

/* Days in a row with any tracking: "current" (ending today, or yesterday so an evening
   that is still in progress does not look like a broken streak) and "best" all-time. */
export function streaks(runs, nowMs = Date.now()) {
  const days = new Set();
  for (const r of runs) {
    if (r.kind === "point") for (const s of r.splits) days.add(dayBars(splitAt(r, s, nowMs)));
    else days.add(dayBars(r.endedAt || nowMs));
  }
  let cur = dayBars(nowMs);
  if (!days.has(cur)) cur -= 1;
  let n = 0;
  while (days.has(cur - n)) n++;
  let best = 0, run = 0, prev = null;
  for (const d of [...days].sort((a, b) => a - b)) {
    run = prev !== null && d === prev + 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return { current: n, best };
}

/* Short duration that never collapses to "0:00": "<10s", then m:ss.
   When a number refers to a whole series (mean/best/worst) use fmtSeries so the text does
   not switch units between rows - mixing "1:37:28" and "<10s" in one line reads as a bug. */
export function fmtLongish(ms) {
  ms = Math.max(0, ms);
  if (ms > 0 && ms < 10_000) return "<10s";
  return fmtLong(ms);
}
/* Series summary: always m:ss (or h:mm:ss), including 0:00 for an empty series. */
export const fmtSeries = (ms) => fmtLong(Math.max(0, ms));
