// Analytics: a page per task (every point ever recorded for it) and a page per run
// (what that stretch of tracking was made of). The two link into each other.
//
//   Tabs
//     1 Overview - cross-run summaries per task (KPIs, charts, insights)
//     2 Trend    - the list of runs + one run's own page
//     3 Tags     - where the time went, by tag
//
// All the maths lives in core/stats.js, all the drawing in features/charts.js, and the store in
// core/runs.js: this module only decides what to show and wires the controls up.
import { $ } from "../core/dom.js";
import { state, mutate } from "../core/state.js";
import { view, refresh } from "../core/view.js";
import { LIVE_ID } from "../core/runs.js";
import { EXPORT_FORMATS, EXPORT_SCOPES } from "../core/constants.js";
import {
  allRuns, deleteRun, clearRuns, onRunsChange, deleteSplit, restoreSplit, addSplit,
  findRun, blueprintFor, store as runStore, createRun, knownReasons, deleteEveryPointFor,
  moveSplit, mergeTaskPoints, splitPointToTask, snapshotHistory, restoreHistory, updateSplit,
  pointsOfRun,
} from "../core/runs.js";
import { onAliasesChange, groupKey, setAlias } from "../core/aliases.js";
import { nameKey, nameTaken, freeName } from "../core/names.js";
import { renameTaskWithHistory } from "../core/bulkops.js";
import { reasonLabel, SAVE_REASONS } from "../core/reasons.js";
import { tagKey } from "../core/tagdata.js";
import { esc } from "../core/util.js";
import {
  TIMEFRAMES, TASK_SORTS, CHART_TARGETS, isTimeframe, runsInRange, computeAnalytics, sortTasks, groupByTask,
  insights, noteParts, fmtChange, fmtSigned, fmtLongish, fmtSeries, streaks, hourHistogram, windowStats,
} from "../core/stats.js";
import { barsChart, lineChart, donutChart, sparkline, progressBar } from "./charts.js";
import { buildExport } from "./exporter.js";
import { ask, choose, askText, picker } from "../ui/dialogs.js";
import { parseDuration as parseDur, toDurationInput as toDurInput } from "../ui/duration.js";
import { toast } from "../ui/toast.js";
import { prefs, savePrefs, devMode } from "./prefs.js";
import { markBind, toDurationInput, parseDuration } from "./inspector.js";

/* ---------- small helpers ---------- */
// History numbers are whole seconds; never print a timed task as "0:00" - show "<10s" instead.
const fmtLong = fmtLongish;
const day = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "—");
const dayFull = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : "—");
const timeFull = (ms) => (ms ? new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "");
const dayTime = (ms) => (ms ? `${day(ms)} ${timeFull(ms)}` : "—");
const pct = (x) => Math.round(x * 100) + "%";
const pl = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const short = (s, n = 18) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const streakLabel = (n) => (n >= 7 ? `${n} days` : `${n} d`);
const keyOf = (name) => groupKey(name);
/* Green when better, red when worse. 'up' = a rise is good (time tracked), 'down' = a rise is bad. */
const tone = (delta, goodWhen = "up") => {
  if (!delta) return "flat";
  return (goodWhen === "up" ? delta > 0 : delta < 0) ? "good" : "bad";
};
const splitTimed = (r) => r.splits.reduce((s, x) => s + x.elapsed, 0);
const isLive = (r) => !!r.live || r.id === "__live__";
const deltaOf = (a, b) => (b > 0 ? (a - b) / b : null);

/* Dev mode gates every editing affordance: with the flag off, none of it is rendered at all. */
const DEV = () => devMode();
/* A point can be edited only on a run that is already recorded; the live run has no stored split. */
const canEdit = (run) => DEV() && !isLive(run);

/* One place that decides what the user is looking at. Everything else reads from it. */
function readView() {
  const tf = isTimeframe(prefs.anTimeframe) ? prefs.anTimeframe : "30d";
  const sort = (TASK_SORTS.some((x) => x.id === prefs.anSort) ? prefs.anSort : "total");
  const chart = (CHART_TARGETS.some((c) => c.id === prefs.anChart) ? prefs.anChart : "total");
  const orient = prefs.anOrient === "h" ? "h" : "v";
  return {
    timeframe: tf,
    customRange: { from: $("#anFrom") ? $("#anFrom").value : "", to: $("#anTo") ? $("#anTo").value : "" },
    compare: !!prefs.anCompare,
    sort, chart, orient,
    taskKey: view.anTaskKey,
    runId: view.anRunId,
    search: view.search || "",
    tagKeys: [...view.tagKeys],
  };
}

function saveViewPrefs(patch) {
  Object.assign(prefs, patch);
  savePrefs();
}

/* ---------- the numbers for the current view ---------- */
function model() {
  const v = readView();
  const all = allRuns();
  const A = computeAnalytics({ runs: all, timeframe: v.timeframe, customRange: v.customRange, tagKeys: v.tagKeys });
  const cur = A.current;
  // "vs previous" must use the same tag filter, or the delta would compare a filtered window
  // with an unfiltered one and report the filter as a change.
  const prev = !v.compare || !A.previous ? null
    : v.tagKeys.length ? { kpis: windowStats(all, A.ranges.previous, { tagKeys: v.tagKeys }, A.nowMs).kpis }
    : A.previous;
  const q = v.search.trim().toLowerCase();
  const visible = q ? cur.tasks.filter((e) => e.name.toLowerCase().includes(q) || e.tags.some((t) => String(t.name || "").toLowerCase().includes(q))) : cur.tasks;
  const rows = sortTasks(visible, v.sort);
  // `chartRows` and `listRows` share one order, so the chart and the numbers view agree.
  const chartRows = v.orient === "h" ? rows : rows.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
  return { v, A, cur, prev, all, base: cur, rows, chartRows, q, searching: !!q };
}

/* Tags present in the history for a window, with how often they appear. */
function historyTags([from, to], all, nowMs) {
  const map = new Map();
  for (const r of runsInRange(all, [from, to], nowMs)) {
    for (const sp of r.splits) for (const g of sp.tags || []) {
      const k = tagKey(g);
      const e = map.get(k) || { key: k, color: g.color, name: g.name, count: 0 };
      e.count++;
      map.set(k, e);
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/* ---------- KPI tiles ---------- */
/*
 * A tile is one headline number with the context that makes it mean something:
 * a delta against the previous stretch, a progress bar or a sparkline, and a caption.
 */
function tile({ label, value, sub = "", value2 = "", delta = null, deltaTone = "flat", deltaLabel = "", visual = "", tone: t = "" }) {
  const d = delta === null || delta === undefined ? "" :
    `<span class="delta ${deltaTone}" title="${esc(deltaLabel)}">${delta > 0 ? "▲" : delta < 0 ? "▼" : "•"} ${esc(fmtChange(Math.abs(delta)))}</span>`;
  return `<div class="tile ${t}" role="group" aria-label="${esc(label + ": " + value)}">` +
    `<span class="tileLabel">${esc(label)}</span>` +
    `<span class="tileVal num">${esc(value)}</span>` +
    (value2 ? `<span class="tileRow"><span class="tileSub2">${esc(value2)}</span></span>` : "") +
    `<span class="tileRow">${d}<span class="tileSub">${esc(sub)}</span></span>` +
    (visual ? `<span class="tileVis">${visual}</span>` : "") +
    `</div>`;
}

function kpiHTML(M) {
  const { prev } = M;
  const cur = M.plain;
  const k = cur.kpis, kp = prev && prev.kpis ? prev.kpis : null;

  const tiles = [];

  // 1. Tracked time - the headline. Sparkline of the same window's daily time.
  const sparkVals = (M.trend || cur.trend).map((b) => b.splits);
  const timeDelta = kp && kp.time.total > 0 && k.time.total > 0 ? deltaOf(k.time.total, kp.time.total) : null;
  tiles.push(tile({
    label: "Tracked time",
    value: fmtLong(k.time.total),
    sub: cur.tasks.length ? `${pl(cur.tasks.length, "task")}` : "no tasks in range",
    // No percentage growth from (or down to) nothing: "+100%" over an empty window is noise.
    delta: timeDelta,
    deltaTone: tone(timeDelta || 0, "neutral"),
    deltaLabel: "vs the previous stretch",
    visual: sparkVals.some((x) => x > 0) ? sparkline({ values: sparkVals }) : "",
  }));

  // 2. Estimate accuracy - how close runs land to plan. Lower is better.
  const acc = k.accuracy;
  const accP = M.prev ? (M.prev.kpis.accuracy || null) : null;
  const within = acc ? acc.onTime / acc.n : null;
  const withinP = accP ? accP.onTime / accP.n : null;
  tiles.push(tile({
    label: "Avg vs estimate",
    value: acc ? (acc.avgAbs < 0.005 ? "on target" : `${acc.signed > 0 ? "+" : "−"}${Math.round(acc.avgAbs * 100)}%`) : "—",
    sub: acc ? `${acc.signed > 0.005 ? "slower" : acc.signed < -0.005 ? "faster" : "on par"} than planned · ${pl(acc.n, "timed task")}` : cur.empty ? "nothing tracked in this range" : "no estimates yet",
    delta: within !== null && withinP !== null ? within - withinP : null,
    deltaTone: tone(within !== null && withinP !== null ? withinP - within : 0, "neutral"),
    deltaLabel: "share of tasks within 10% of the estimate, vs the previous stretch",
    value2: acc ? `${Math.round(within * 100)}% within 10%` : "",
    visual: acc ? progressBar({ done: acc.onTime, total: acc.n, label: "within 10% of the estimate" }) : "",
  }));

  // 3. Finished - did the plan actually get done.
  const doneFrac = k.finished.of ? k.finished.done / k.finished.of : 0;
  tiles.push(tile({
    label: "Tasks finished",
    value: `${k.finished.done}/${k.finished.of}`,
    sub: k.finished.of ? `${pct(doneFrac)} of timed tasks` : "nothing timed yet",
    visual: k.finished.of ? progressBar({ done: k.finished.done, total: k.finished.of, label: "finished" }) : "",
    tone: k.finished.of && doneFrac >= 0.8 ? "goodTile" : "",
  }));

  // 4. Off-Track - the silent time sink.
  const offShare = k.offShare;
  const offP = kp ? kp.offShare : null;
  const offDelta = offShare !== null && offP !== null && offP > 0 ? offShare - offP : null;
  tiles.push(tile({
    label: "Off-Track",
    value: offShare === null ? "—" : pct(offShare),
    sub: offShare === null ? (cur.empty ? "nothing tracked in this range" : "nothing tracked yet") : fmtLong(k.time.offTrack) + " with no task",
    delta: offDelta,
    deltaTone: tone(offDelta === null ? 0 : -offDelta, "up"), // lower share is good
    deltaLabel: "share of tracked time vs the previous stretch (lower is better)",
    visual: offShare === null ? "" : `<span class="meter"><span class="meterFill ${offShare >= 0.25 ? "bad" : offShare >= 0.1 ? "warn" : ""}" style="width:${clamp(offShare * 100, 0, 100)}%"></span></span>`,
    tone: offShare !== null && offShare >= 0.25 ? "warnTile" : "",
  }));

  return `<div class="tiles">${tiles.join("")}</div>`;
}

function insightsHTML(M) {
  const notes = insights(M.plain, M.prev, M.A.label);
  if (!notes.length) return "";
  return `<ul class="anInsights">` + notes.map((n) =>
    `<li>${noteParts(n).map((p) => (p.strong ? `<strong>${esc(p.text)}</strong>` : esc(p.text))).join("")}</li>`
  ).join("") + `</ul>`;
}

/* ---------- per-task chart (cross-run) ---------- */
function taskMetric(e, id) {
  switch (id) {
    case "mean": return { value: e.mean, sub: `${pl(e.count, "run")}`, label: "avg" };
    case "last": return { value: e.last ? e.last.value : 0, sub: e.last ? `last ${day(e.last.at)}` : "no runs", label: "last run" };
    case "best": return { value: e.best, sub: `best of ${e.count}`, label: "best" };
    case "total":
    default: return { value: e.total, sub: `${e.mean ? "avg " + fmtLong(e.mean) : ""}${e.count ? " · " + pl(e.count, "run") : ""}`, label: "total" };
  }
}

function taskItems(M) {
  const chart = M.v.chart;
  return M.chartRows.map((e) => {
    const m = taskMetric(e, chart);
    // Colour tells the estimate story in every mode: faster than plan, slower, or no estimate.
    const over = e.est > 0 && (chart === "mean" ? e.mean : m.value) > e.est;
    const cls = e.est > 0 ? (over ? "over" : "under") : "noest";
    const tipHtml =
      `<strong>${esc(e.name)}</strong>` +
      `<br>${esc(m.label)}: <b>${esc(fmtLong(m.value))}</b>` +
      (e.est ? ` · estimate ${esc(fmtLong(e.est))}` : "") +
      `<br>${pl(e.count, "run")} · avg ${esc(fmtLong(e.mean))} · best ${esc(fmtLong(e.best))}` +
      (e.last ? `<br>last ${esc(dayFull(e.last.at))}` : "");
    return { key: e.key, label: short(e.name), value: m.value, cls, tip: tipHtml };
  });
}

/* Ranked number rows (the "Numbers" view). */
function numbersHTML(M) {
  if (!M.rows.length) return emptyState(M);
  const max = Math.max(1, ...M.rows.map((e) => (M.v.chart === "total" ? e.total : taskMetric(e, M.v.chart).value)));
  return `<ul class="anList numList">` + M.rows.map((e, i) => {
    const w = Math.round((e.total / max) * 100);
    const vs = e.vsEst === null ? "" : `<span class="${e.vsEst > 1.02 ? "behind" : e.vsEst < 0.98 ? "ahead" : "muted"}">${e.vsEst > 1.02 ? "▲" : e.vsEst < 0.98 ? "▼" : "•"} ${pct(Math.abs(e.vsEst - 1))}</span>`;
    return `<li class="anRow" data-task="${esc(e.key)}" tabindex="0" role="button" aria-label="Open ${esc(e.name)}">` +
      `<span class="anRank num">${i + 1}</span>` +
      `<span class="anName">${esc(e.name)}</span>` +
      `<span class="anMeta muted">${pl(e.count, "run")} · avg ${fmtLong(e.mean)} · best ${fmtLong(e.best)}${vs ? " · vs est " + vs : ""}</span>` +
      `<span class="anBar"><span style="width:${w}%"></span></span>` +
      `<span class="anTotal num">${fmtLong(e.total)}</span>` +
      `</li>`;
  }).join("") + `</ul>`;
}

function emptyState(M) {
  // Nothing anywhere: explain *how* history gets written rather than showing four zero tiles.
  if (!M.all.length) return firstVisitHTML();
  const notes = [];
  if (M.v.tagKeys.length) notes.push("No runs in this timeframe have the selected tags.");
  else if (M.v.timeframe !== "all") notes.push(`Nothing ended inside this timeframe (${M.A.label}). Try a wider timeframe.`);
  else notes.push("No runs carry task times yet: runs that were entirely off-track have nothing per task.");
  return `<div class="anEmpty"><p>${esc(notes[0])}</p>` +
    (M.v.timeframe !== "all" || M.v.tagKeys.length ? `<button type="button" class="anMini" data-act="widen">Show all time</button>` : "") + `</div>`;
}

/*
 * First visit, no history at all. The KPI row can only show zeros, so it is replaced with the
 * one useful thing: how history gets written. Running is deliberately not enough on its own -
 * a run is folded at reset / library load / delete - so promising "start the timer" would be
 * a lie that leaves people wondering why the page still says zero.
 */
function firstVisitHTML() {
  const live = allRuns().some(isLive);
  return `<div class="anFirst">
    <h3>Nothing recorded yet</h3>
    <p class="muted">Analytics reads folded runs, not raw seconds. A run is folded when you
      <b>Reset run</b>, <b>load from the library</b>, or <b>delete the current run</b>.</p>
    <ul class="anFirstList">
      <li><b>Track a few splits, then reset.</b> That fold is what fills this page.</li>
      <li><b>Reuse task names.</b> Repeats of the same name become one series, so average,
        best and trend mean something.</li>
      <li><b>Tasks can opt out.</b> A task with logging switched off is skipped; one that is
        "not counted" still records, it just leaves the plan.</li>
    </ul>
    <p class="small muted">${live
      ? "Your current run is on the clock - it appears once it is folded."
      : "Add a task and press Start to begin."}</p>
  </div>`;
}

/* ---------- task page: every point recorded for one task ---------- */
const DRILLS = [
  { id: "time", label: "Time per run" },
  { id: "pace", label: "Per-day pace" },
  { id: "compare", label: "Estimate vs actual" },
];

/* All recorded points for a task, newest first, each still tied to the run it came from. */
function taskPoints(M, key) {
  const out = [];
  for (const r of M.all) {
    for (const s of r.splits) {
      if (keyOf(s.name) === key) out.push({ run: r, split: s, at: pointAt(r, s) });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

/* When a point was recorded: a point saved on its own carries its own time, a run's split the
   moment its run closed. */
export const pointAt = (r, s) => (r && r.kind === "point" && s.at) || (r && r.endedAt) || s.at || 0;
/* A point saved on its own (Reset time with "keep this time") is not part of a run. */
export const isLoosePoint = (r) => !!r && r.kind === "point";

function formerNamesNote(e) {
  if (!e.formerNames || !e.formerNames.length) return "";
  const list = e.formerNames.map((n) => `<em>${esc(n)}</em>`).join(", ");
  return `<p class="muted small">Includes earlier points recorded as ${list} - renaming kept them in this series without rewriting them.</p>`;
}

function pointRow(run, s, editable) {
  const over = s.est > 0 && s.elapsed > s.est;
  const live = isLive(run);
  // A point saved on its own is dated by itself; a run's split by the moment the run closed.
  const at = pointAt(run, s);
  // The run column: the run this point belongs to (or came from), or that it is not part of one.
  const where = live
    ? `<span class="ptName muted small">in progress</span>`
    : `<span class="ptName muted small">${isLoosePoint(run) ? "saved on its own" : esc(reasonLabel(run.reason))}</span>`;
  return `<li class="ptRow${live ? " live" : ""}${isLoosePoint(run) ? " loosePoint" : ""}" data-run="${esc(run.id)}" data-split="${esc(s.id)}">
    <span class="ptWhen">${dayTime(at)}</span>
    ${where}
    <span class="ptNum num"${editable ? ` data-bind="split.est" data-run="${esc(run.id)}" data-split="${esc(s.id)}"` : ""}>${s.est ? fmtLong(s.est) : "—"}</span>
    <span class="ptNum num"${editable ? ` data-bind="split.elapsed" data-run="${esc(run.id)}" data-split="${esc(s.id)}"` : ""}>${fmtLong(s.elapsed)}</span>
    <span class="ptDelta ${s.est ? (over ? "behind" : "ahead") : "muted"}">${s.est ? fmtSigned(s.elapsed - s.est) : "—"}</span>
    <span class="ptDone ${s.done ? "ahead" : "muted"}">${s.done ? "finished" : "open"}</span>
    <span class="ptActs">${editable ? `<button type="button" class="ptMove" data-move-split="${esc(s.id)}" data-run="${esc(run.id)}" title="Move this point to another task, or split it into a new one" aria-label="Move this point">⇄</button>` : ""}${
      editable ? `<button type="button" class="ptDel" data-del-split="${esc(s.id)}" data-run="${esc(run.id)}" title="Delete this point" aria-label="Delete this point">✕</button>` : ""}` +
      `<button type="button" class="ptOpen" data-open-run="${esc(run.id)}" title="${isLoosePoint(run) ? "Open the point's own record" : "Open the run this point belongs to"}">${live ? "live" : isLoosePoint(run) ? "point →" : "run →"}</button></span>
  </li>`;
}

function pointsTableHTML(M, e) {
  const pts = taskPoints(M, e.key);
  if (!pts.length) return `<div class="anEmpty"><p>No recorded points in this timeframe.</p></div>`;
  const editable = DEV();
  return `<div class="ptHead">
      <h4>Recorded points <span class="muted small">${pl(pts.length, "point")}${(() => {
        const runs = new Set(pts.filter((p) => !isLoosePoint(p.run) && !p.run.live).map((p) => p.run.id)).size;
        const loose = pts.filter((p) => isLoosePoint(p.run)).length;
        return ` in ${pl(runs, "run")}${loose ? ` · ${loose} saved on its own` : ""}`;
      })()}</span></h4>
      ${editable ? `<button type="button" class="anMini" data-act="addPoint">+ Add a point</button>` : ""}
    </div>
    <ul class="ptList">
      <li class="ptRow ptHeadRow"><span>When</span><span>Run</span><span class="ptNum">Est</span><span class="ptNum">Actual</span><span>Δ</span><span>State</span><span></span></li>
      ${pts.map(({ run, split }) => pointRow(run, split, canEdit(run))).join("")}
    </ul>`;
}

function detailHTML(M) {
  const e = M.cur.tasks.find((x) => x.key === M.v.taskKey);
  if (!e) return DETAIL_MISSING(M);
  const drill = DRILLS.some((d) => d.id === view.anDrill[M.v.taskKey]) ? view.anDrill[M.v.taskKey] : "time";

  const runPts = e.runs.map((r, i) => ({
    x: day(r.at),
    value: r.value,
    value2: r.est,
    tip: `Run ${i + 1} · ${dayFull(r.at)}` + (r.live ? " (in progress)" : "") +
      `\n${fmtLong(r.value)} vs estimate ${fmtLong(r.est)}` +
      `\n${r.value > r.est ? "+" : r.value < r.est ? "−" : ""}${fmtLong(Math.abs(r.value - r.est))} · ${r.done ? "finished" : "not finished"}`,
  }));

  let chartHTML = "";
  if (drill === "time") {
    chartHTML = `<h4>Time per run <span class="muted small">dashed line = estimate</span></h4>` +
      lineChart({ points: runPts, title: `${e.name}: time per run`, height: 200 });
  } else if (drill === "pace") {
    // One point per day with a run of this task: how it went across days.
    const byDay = new Map();
    for (const r of e.runs) {
      const d = new Date(r.at); d.setHours(0, 0, 0, 0);
      const k = d.getTime();
      const b = byDay.get(k) || { sum: 0, n: 0, est: r.est };
      b.sum += r.value; b.n++;
      byDay.set(k, b);
    }
    const pts = [...byDay].sort((a, b) => a[0] - b[0]).map(([k, b]) => ({
      x: day(k), value: b.sum / b.n, value2: b.est,
      tip: `${dayFull(k)}: ${pl(b.n, "run")}, avg ${fmtLong(b.sum / b.n)} (estimate ${fmtLong(b.est)})`,
    }));
    chartHTML = `<h4>Average per day <span class="muted small">dashed line = estimate</span></h4>` +
      lineChart({ points: pts, title: `${e.name}: average per day`, height: 200 });
  } else {
    // One scale for the whole list, so bar lengths compare across rows.
    const top = Math.max(1, ...e.runs.flatMap((r) => [r.est, r.value]));
    chartHTML = `<h4>Estimate vs actual, last ${Math.min(e.count, 10)} runs <span class="muted small">grey = estimate</span></h4><ul class="cmpRows">` +
      e.runs.slice(-10).reverse().map((r) => {
        const over = r.value > r.est;
        return `<li><span class="muted small">${day(r.at)}</span>` +
          `<span class="cmpTrack"><span class="cmpBar est" style="width:${clamp((r.est / top) * 100, 1, 100)}%"></span>` +
          `<span class="cmpBar act ${over ? "over" : "under"}" style="width:${clamp((r.value / top) * 100, 1, 100)}%"></span></span>` +
          `<span class="num small">${fmtLong(r.value)}</span>` +
          `<span class="small ${over ? "behind" : "ahead"}">${fmtSigned(r.value - r.est)}</span></li>`;
      }).join("") + `</ul>`;
  }

  const stats = [
    ["Runs", String(e.count)],
    ["Total", fmtSeries(e.total)],
    ["Average", fmtSeries(e.mean)],
    ["Median", fmtSeries(e.median)],
    ["Best", fmtSeries(e.best)],
    ["Worst", fmtSeries(e.worst)],
    ["Estimate", e.est ? fmtLong(e.est) : "—"],
    ["Avg vs estimate", e.est ? fmtSigned(e.diff) : "—"],
    ["Finished", `${e.done} of ${e.count}`],
    ["Last run", e.last ? day(e.last.at) : "—"],
  ];

  const first = e.first, last = e.last;
  // A rounded per-run slope is meaningless below 10s, so small changes read as steady.
  const trendNote = e.count >= 3 && Math.abs(e.slope) >= 10_000
    ? `${e.slope < 0 ? "Getting faster" : "Getting slower"} by about ${fmtSeries(Math.round(Math.abs(e.slope) / 1000) * 1000)} per run.`
    : e.count >= 3 ? "Holding steady across runs." : "Run it a few more times to see a trend.";

  return `<section class="detail">
    <div class="detailHead">
      <div>
        <button type="button" class="anMini" id="anBack">← All tasks</button>
        <h3 class="detailTitle">${esc(e.name)}</h3>
        <p class="muted small">${pl(e.count, "run")}${first && last && e.count > 1 ? ` · ${day(first.at)} → ${day(last.at)}` : ""} · ${trendNote}</p>
        ${formerNamesNote(e)}
      </div>
      <div class="detailActions">
        <button type="button" class="anMini danger" id="anForgetTask">Delete all data</button>
      </div>
    </div>
    <div class="anSeg smallSeg" role="tablist" aria-label="Chart">` +
      DRILLS.map((d) => `<button type="button" role="tab" aria-selected="${d.id === drill}" class="${d.id === drill ? " on" : ""}" data-drill="${d.id}">${d.label}</button>`).join("") +
    `</div>
    <div class="detailChart">${chartHTML}</div>
    <div class="statGrid">${stats.map(([k, v]) => `<div><span class="label">${k}</span><span class="num">${esc(v)}</span></div>`).join("")}</div>
    ${pointsTableHTML(M, e)}
    <details><summary class="muted small">Housekeeping</summary>
      <p class="muted small">Renaming a task keeps its earlier points in this series without rewriting them:
        a recorded point still says what the task was called on that day.</p>
      <div class="row"><button type="button" id="anForgetTask2" class="danger">Delete every recorded point for "${esc(e.name)}"</button></div>
    </details>
  </section>`;
}

function DETAIL_MISSING(M) {
  const known = M.all.some((r) => r.splits.some((s) => keyOf(s.name) === M.v.taskKey));
  return `<div class="anEmpty"><p>${known
    ? `"${esc(M.v.taskKey)}" has no recorded points inside ${esc(M.A.label)}.`
    : `"${esc(M.v.taskKey)}" is no longer in your history.`}</p>
    <button type="button" class="anMini" id="anBack">← All tasks</button></div>`;
}

/* ---------- overview (cross-run summaries) ---------- */
/* The panel header: chart choice, sort, orientation, chart/numbers, and the merge entry point. */
function overviewHead(M) {
  return `<div class="panelHead">
      <h3>Time per task</h3>
      <div class="panelTools">
        <label class="anField"><span class="sr">Chart</span>
          <select id="anChartSel" aria-label="What to chart">${CHART_TARGETS.map((c) => `<option value="${c.id}"${c.id === M.v.chart ? " selected" : ""}>${c.label}</option>`).join("")}</select>
        </label>
        <label class="anField"><span class="sr">Sort</span>
          <select id="anSortSel" aria-label="Sort tasks">${TASK_SORTS.map((s) => `<option value="${s.id}"${s.id === M.v.sort ? " selected" : ""}>Sort: ${s.label}</option>`).join("")}</select>
        </label>
        <div class="anSeg iconSeg" role="radiogroup" aria-label="Orientation">
          <button type="button" role="radio" aria-checked="${M.v.orient === "v"}" class="${M.v.orient === "v" ? "on" : ""}" data-orient="v" title="Vertical bars" aria-label="Vertical bars">▥</button>
          <button type="button" role="radio" aria-checked="${M.v.orient === "h"}" class="${M.v.orient === "h" ? "on" : ""}" data-orient="h" title="Horizontal bars" aria-label="Horizontal bars">☰</button>
        </div>
        <div class="anSeg" role="radiogroup" aria-label="Show as">
          <button type="button" role="radio" aria-checked="${!view.anNumMode}" class="${!view.anNumMode ? "on" : ""}" data-mode="chart">Chart</button>
          <button type="button" role="radio" aria-checked="${view.anNumMode}" class="${view.anNumMode ? "on" : ""}" data-mode="numbers">Numbers</button>
        </div>
        <button type="button" class="anMini" data-act="startMerge" title="Combine two or more tasks into one series">⇄ Merge tasks</button>
      </div>
    </div>
    <div class="panelFilter">
      <input id="anSearch" type="search" value="${esc(M.v.search)}" placeholder="Find a task or tag" aria-label="Find a task" autocomplete="off">
      ${M.searching ? `<span class="muted small">${M.rows.length} of ${M.cur.tasks.length} matching</span>` : ""}
    </div>`;
}

function overviewHTML(M) {
  if (!M.cur.tasks.length && !M.cur.off) return emptyState(M);
  if (M.v.taskKey) return detailHTML(M);

  const head = overviewHead(M);
  if (view.anMerging) return head + mergePanelHTML(M);

  const body = !M.rows.length
    ? (M.cur.tasks.length ? `<div class="anEmpty"><p>No task matches “${esc(M.v.search)}”.</p><button type="button" class="anMini" data-act="clearSearch">Clear search</button></div>` : emptyState(M))
    : view.anNumMode ? numbersHTML(M) : barsChart({
      items: taskItems(M),
      orientation: M.v.orient,
      // Vertical bars draw in a 640-wide viewBox; a short box keeps them from towering.
      height: M.v.orient === "v" ? 180 : 210,
      format: M.v.chart === "total" ? fmtLong : fmtLong,
      title: `${CHART_TARGETS.find((c) => c.id === M.v.chart).label} per task`,
    });

  const legend = M.rows.length
    ? `<p class="chartLegend muted small"><i class="sw under"></i> under estimate <i class="sw over"></i> over estimate <i class="sw noest"></i> no estimate <span class="lgHint">Hover a bar for details · tap to open the task</span></p>`
    : "";

  // Touch users never see hover tooltips, so |touch| picks the number card instead.
  const picked = M.rows.find((e) => e.key === pickState.key) || null;
  return head + body + legend + (M.rows.length
    ? `<div id="anPick" class="anPick${picked ? "" : " empty"}" aria-live="polite">${picked ? pickHTML(M, picked) : `<span class="muted">Select a bar to see its numbers.</span>`}</div>`
    : "");
}

/* ---------- merge tasks ---------- */
/*
 * Two tasks can be the same job recorded under two names (before a rename, or two spellings of
 * one thing). Merging folds every recorded point of the sources into the target series. A run
 * holds one point per task, so when a source and the target both have a point from the same run
 * the two numbers are averaged into one - the pair answered "how long did this take" together.
 */
function mergePanelHTML(M) {
  const tasks = M.cur.tasks;
  const picked = tasks.filter((e) => view.anMergeSel.has(e.key));
  const targetKey = picked.length ? picked[picked.length - 1].key : null;
  const rows = tasks.map((e) => {
    const on = view.anMergeSel.has(e.key);
    const isTarget = e.key === targetKey;
    return `<li><label class="pickRow${on ? " on" : ""}${isTarget ? " target" : ""}">
      <input type="checkbox" data-merge-key="${esc(e.key)}"${on ? " checked" : ""}>
      <span class="pickText">
        <span class="pickLabel">${esc(e.name)}${isTarget ? ' <span class="badge ok">target</span>' : ""}</span>
        <span class="pickSub muted small">${pl(e.count, "run")} · ${fmtLong(e.total)} total · avg ${fmtLong(e.mean)}${e.est ? ` · est ${fmtLong(e.est)}` : ""}</span>
      </span>
      ${on && !isTarget ? `<button type="button" class="anMini" data-merge-target="${esc(e.key)}" title="Merge into this one instead">Make target</button>` : ""}
    </label></li>`;
  }).join("");
  const preview = mergePreview(M, picked, targetKey);
  return `<div class="mergePanel">
    <p class="muted small">
      Tick two or more tasks, then pick which one becomes the target. Every point of the others moves
      to it. When a run has a point for <em>both</em> a source and the target, the two are
      <b>averaged</b> into one point - one run, one number. Nothing is deleted without saying so first.
    </p>
    <ul class="pickList mergeList">${rows || '<li class="muted">No tasks in this timeframe.</li>'}</ul>
    ${preview}
    <div class="row wrap">
      <button type="button" class="anMini" data-act="cancelMerge">Cancel</button>
      <button type="button" class="anMini primary" data-act="doMerge"${picked.length >= 2 ? "" : " disabled"}>${picked.length >= 2 ? `Merge ${picked.length} tasks` : "Pick at least two"}</button>
    </div>
  </div>`;
}

/* What the merge would do, counted over all history (not only the window). */
function mergePreview(M, picked, targetKey) {
  if (picked.length < 2 || !targetKey) return `<p class="muted small mergePreview">Pick a source and a target to see what merging does.</p>`;
  const sources = picked.filter((e) => e.key !== targetKey);
  const target = picked.find((e) => e.key === targetKey);
  const keys = new Set(sources.map((e) => e.key));
  let moved = 0, averaged = 0;
  const runs = new Set();
  for (const r of runStore.runs) {
    const src = r.splits.filter((s) => keys.has(keyOf(s.name)));
    if (!src.length) continue;
    runs.add(r.id);
    const hasTarget = r.splits.some((s) => keyOf(s.name) === targetKey);
    for (const s of src) {
      if (hasTarget) averaged++;
      // A second source in the same run averages into the first one, not with the target.
      else if (!moved) moved++;
      else averaged++;
    }
  }
  return `<div class="mergePreview">
    <div><span class="label">Merges into</span><span class="num">${esc(target.name)}</span></div>
    <div><span class="label">Points moved</span><span class="num">${moved}</span></div>
    <div><span class="label">Points averaged</span><span class="num">${averaged}</span></div>
    <div><span class="label">Runs touched</span><span class="num">${runs.size}</span></div>
    <p class="muted small">New series: ${fmtSeries(target.total + sources.reduce((n, e) => n + e.total, 0))} over ${pl(target.count + sources.reduce((n, e) => n + e.count, 0), "point")} (before averaging same-run duplicates).</p>
  </div>`;
}

/* ---------- trend tab: the list of runs, or one run's page ---------- */
function trendHTML(M) {
  if (M.v.runId) return runPageHTML(M);
  const { cur } = M;
  if (!cur.runs.length && !cur.trend.some((b) => b.splits)) return emptyState(M);
  const t = cur.trend;
  const pts = t.map((b) => ({
    x: day(b.bars * 86400000),
    value: b.splits,
    tip: `${dayFull(b.bars * 86400000)}\nTracked ${fmtLong(b.splits)} across ${pl(b.tasks, "task")}` + (b.offTrack ? `\nOff-Track ${fmtLong(b.offTrack)}` : ""),
  }));
  const days = t.filter((b) => b.splits > 0);
  const best = days.slice().sort((a, b) => b.splits - a.splits)[0];
  const avgDay = days.length ? days.reduce((s, b) => s + b.splits, 0) / days.length : 0;
  // Streak is an all-history fact; the chart above is the current window.
  const st = streaks(M.all, M.A.nowMs);

  return `<div class="panelHead"><h3>Tracked time per day</h3>
      <div class="panelTools"><span class="muted small">${pl(days.length, "active day")} in this range</span></div>
    </div>
    ${lineChart({ points: pts, title: "Tracked time per day", height: 220 })}
    <div class="miniStats">
      <div><span class="label">Avg active day</span><span class="num">${fmtLong(avgDay)}</span></div>
      <div><span class="label">Biggest day</span><span class="num">${best ? fmtLong(best.splits) : "—"}</span></div>
      <div><span class="label">Streak now</span><span class="num">${streakLabel(st.current)}</span><span class="sub">best ${streakLabel(st.best)}</span></div>
      <div><span class="label">Runs completed</span><span class="num">${cur.runs.filter((r) => !isLive(r)).length}</span></div>
    </div>
    <div class="panelHead"><h3>Time of day</h3><div class="panelTools"><span class="muted small">when you are tracking</span></div></div>
    ${hourBarsHTML(M)}
    <div class="panelHead"><h3>Runs</h3>
      <div class="panelTools">
        <span class="muted small">${pl(cur.runs.length, "run")} in this range · open one for its tasks</span>
        ${DEV() ? `<button type="button" class="anMini" data-act="newRun">+ New run</button>` : ""}
      </div>
    </div>
    ${runListHTML(M)}`;
}

function hourBarsHTML(M) {
  const hours = hourHistogram(runsInRange(M.all, M.A.ranges.current, M.A.nowMs), M.A.nowMs);
  const max = Math.max(1, ...hours.map((h) => h.value));
  if (!hours.some((h) => h.value > 0)) return `<div class="anEmpty"><p>No tracked time in this range.</p></div>`;
  return `<div class="hourStrip" role="list" aria-label="Tracked time by hour of day">` +
    hours.map((h) => {
      const ph = clamp(h.value / max, 0, 1);
      return `<div class="hourCell" role="listitem" title="${String(h.h).padStart(2, "0")}:00 · ${fmtLong(h.value)} · ${pl(h.tips, "task")}" tabindex="0">` +
        `<span class="hourBar" style="height:${Math.max(2, Math.round(ph * 100))}%"></span>` +
        (h.h % 6 === 0 ? `<span class="hourTick">${String(h.h).padStart(2, "0")}</span>` : "") + `</div>`;
    }).join("") + `</div>`;
}

/* The runs themselves: one card each, newest first. */
function runListHTML(M) {
  // Points saved on their own are not runs (they belong to whatever run they came from, if any),
  // so they get a short list of their own below the runs instead of a card that reads like one.
  const all = M.cur.runs.slice().sort((a, b) => (pointAt(b, b.splits[0]) || 0) - (pointAt(a, a.splits[0]) || 0));
  const list = all.filter((r) => !isLoosePoint(r));
  const loose = all.filter((r) => isLoosePoint(r));
  if (!list.length && !loose.length) return emptyState(M);
  return loosePointsHTML(loose) + (list.length ? `<ul class="runList runListNew">` + list.map((r) => {
    const timed = splitTimed(r);
    const top = r.splits.slice().sort((a, b) => b.elapsed - a.elapsed).slice(0, 4);
    return `<li class="${isLive(r) ? "live" : ""}">
      <div class="runTop">
        <button type="button" class="runOpen" data-open-run="${esc(r.id)}"><span class="runDate">${dayTime(r.endedAt)}</span></button>
        <span class="pill small${isLive(r) ? " livePill" : ""}">${esc(reasonLabel(r.reason))}</span>
        <span class="num runTotal">${fmtLong(timed)}</span>
        ${isLive(r) ? "" : `<button type="button" data-del="${esc(r.id)}" class="delbtn" aria-label="Delete this run">Delete</button>`}
      </div>
      ${segmentBar(r, { link: true })}
      <div class="muted small">${top.map((s) => `${esc(s.name)} ${fmtLong(s.elapsed)}`).join(" · ")}${r.splits.length > 4 ? ` · +${r.splits.length - 4} more` : ""}${r.offTrack ? ` · Off-Track ${fmtLong(r.offTrack)}` : ""}</div>
    </li>`;
  }).join("") + `</ul>` : "");
}

/* Points kept on their own ("Reset time" -> Keep this time): one line each, newest first. */
function loosePointsHTML(points) {
  if (!points.length) return "";
  const rows = points.map((r) => {
    const s = r.splits[0];
    if (!s) return "";
    const over = s.est > 0 && s.elapsed > s.est;
    return `<li class="looseRow" data-run="${esc(r.id)}">
      <span class="ptWhen">${dayTime(pointAt(r, s))}</span>
      <button type="button" class="lpName" data-open-task="${esc(keyOf(s.name))}" title="Open this task's page">${esc(s.name)}</button>
      <span class="ptNum num">${fmtLong(s.elapsed)}</span>
      <span class="ptDelta ${s.est ? (over ? "behind" : "ahead") : "muted"}">${s.est ? fmtSigned(s.elapsed - s.est) : "—"}</span>
      <span class="muted small">saved on its own</span>
    </li>`;
  }).join("");
  return `<div class="loosePoints">
    <h4>Points saved on their own <span class="muted small">${pl(points.length, "point")} kept with "Reset time", outside the runs above</span></h4>
    <ul class="looseList">${rows}</ul>
  </div>`;
}

/* Stacked bar of a run's splits. In a list every segment links to that task's page. */
function segmentBar(r, { link = false } = {}) {
  const segs = r.splits.map((s, i) => {
    const flex = Math.max(1, s.elapsed);
    const title = `${s.name} · ${fmtLong(s.elapsed)}`;
    const attrs = link ? ` data-open-task="${esc(keyOf(s.name))}" role="button" tabindex="0" aria-label="${esc(title)} - open task"` : "";
    return `<span class="runSeg c${i % 4}" style="flex:${flex} 1 0" title="${esc(title)}"${attrs}></span>`;
  }).join("");
  const off = r.offTrack ? `<span class="runSeg off" style="flex:${Math.max(1, r.offTrack)} 1 0" title="Off-Track · ${esc(fmtLong(r.offTrack))}"></span>` : "";
  return `<div class="runBar" role="${link ? "group" : "img"}" aria-label="${link ? "Each task in this run - pick one to open it" : "Breakdown of this run"}">${segs}${off}</div>`;
}

/* ---------- run page ---------- */
function runPageHTML(M) {
  // The run in progress is only ever in the live list; a stored record is looked up in the store.
  const run = M.v.runId === LIVE_ID ? M.all.find((r) => r.id === LIVE_ID) : findRun(M.v.runId);
  if (!run) {
    return `<div class="anEmpty"><p>That run is no longer in your history.</p>
      <button type="button" class="anMini" data-act="backToRuns">← All runs</button></div>`;
  }
  const timed = splitTimed(run);
  const live = isLive(run);
  const editable = canEdit(run);
  const rows = run.splits.slice().sort((a, b) => b.elapsed - a.elapsed);
  const max = Math.max(1, ...rows.map((s) => Math.max(s.elapsed, s.est)));

  /*
   * A point saved on its own ("Reset time" -> Keep this time) has no run to describe. Its page is
   * the record itself - when it happened, what it holds - plus the run it came from, if that run
   * was ever recorded.
   */
  const loose = isLoosePoint(run);
  const looseTitle = loose ? dayTime(pointAt(run, run.splits[0])) : dayTime(run.endedAt);
  const looseRun = loose ? findRun(run.runId || "") : null;
  const looseSub = loose
    ? `Saved on its own${looseRun ? ` from the run of ${dayTime(looseRun.endedAt)}` : ""} · ${fmtLong(run.splits[0] ? run.splits[0].elapsed : 0)} · kept with "Reset time"`
    : `${esc(reasonLabel(run.reason))}${run.startedAt && run.endedAt ? ` · ${timeFull(run.startedAt)} → ${timeFull(run.endedAt)}` : ""} · ${pl(rows.length, "task")} · ${fmtLong(timed)} tracked`;
  const head = `<section class="detail runDetail${loose ? " loosePointDetail" : ""}" data-run="${esc(run.id)}">
    <div class="detailHead">
      <div>
        <button type="button" class="anMini" data-act="backToRuns">← ${loose ? "All points" : "All runs"}</button>
        <h3 class="detailTitle">${loose ? looseTitle : `<span${editable ? ' data-bind="run.endedAt"' : ""}>${looseTitle}</span>`}</h3>
        <p class="muted small">${looseSub}</p>
      </div>
      <div class="detailActions">
        ${DEV() ? `<button type="button" class="anMini" data-act="newRun">+ New run</button>` : ""}
        ${live ? "" : `<button type="button" class="anMini danger" data-act="delRun">Delete run</button>`}
      </div>
    </div>
    ${live ? `<p class="muted small anFoot">This run is still in progress: it is recorded when you reset, load a set or delete the current run.</p>` : ""}
    ${segmentBar(run)}
    <div class="miniStats">
      <div><span class="label">Tracked</span><span class="num">${fmtLong(timed)}</span></div>
      <div><span class="label">Off-Track</span><span class="num"${editable ? ' data-bind="run.offTrack"' : ""}>${fmtLong(run.offTrack || 0)}</span></div>
      <div><span class="label">Run total</span><span class="num">${fmtLong(run.total)}</span></div>
      <div><span class="label">Finished</span><span class="num">${run.splits.filter((s) => s.done).length}/${run.splits.length}</span></div>
    </div>
  </section>`;

  const taskRows = rows.map((s) => {
    const over = s.est > 0 && s.elapsed > s.est;
    const w = Math.round((s.elapsed / max) * 100);
    const we = s.est ? Math.round((s.est / max) * 100) : 0;
    return `<li class="rpRow" data-run="${esc(run.id)}" data-split="${esc(s.id)}">
      <button type="button" class="rpName" data-open-task="${esc(keyOf(s.name))}" title="Open this task's page">${esc(s.name)}</button>
      <span class="cmpTrack rpTrack"><span class="cmpBar est" style="width:${clamp(we, 1, 100)}%"></span><span class="cmpBar act ${over ? "over" : "under"}" style="width:${clamp(w, 1, 100)}%"></span></span>
      <span class="ptNum num"${editable ? ` data-bind="split.est" data-run="${esc(run.id)}" data-split="${esc(s.id)}"` : ""}>${s.est ? fmtLong(s.est) : "—"}</span>
      <span class="ptNum num"${editable ? ` data-bind="split.elapsed" data-run="${esc(run.id)}" data-split="${esc(s.id)}"` : ""}>${fmtLong(s.elapsed)}</span>
      <span class="ptDelta ${s.est ? (over ? "behind" : "ahead") : "muted"}">${s.est ? fmtSigned(s.elapsed - s.est) : "—"}</span>
      <span class="ptDone ${s.done ? "ahead" : "muted"}">${s.done ? "finished" : "open"}</span>
      <span class="ptActs">${editable ? `<button type="button" class="ptDel" data-del-split="${esc(s.id)}" data-run="${esc(run.id)}" title="Remove this task from the run" aria-label="Remove this task from the run">✕</button>` : ""}</span>
    </li>`;
  }).join("");

  return head + `<div class="ptHead"><h4>${loose ? "The saved point" : "Tasks in this run"} <span class="muted small">${pl(rows.length, "task")}</span></h4>
      ${editable ? `<span class="muted small">Click a value to edit it.${loose ? "" : " Click the date above to change when this run happened."}</span>` : ""}
    </div>
    <ul class="rpList ptList">${taskRows || `<li class="muted small ptRowEmpty">No timed tasks in this run${run.offTrack ? " - it was all Off-Track" : ""}.</li>`}</ul>
    ${pointsOfRunHTML(run)}
    ${editable ? addToRunHTML(run) : ""}`;
}

/* Points kept before their run was recorded cannot have known its id (see runs.js: LIVE_ID). The
   run page recognises those by the run's own window, so the link still points the right way. */
function pointsSavedDuring(run) {
  const known = pointsOfRun(run.id);
  if (!run || run.live || !run.endedAt) return known;
  const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  const extra = runStore.runs.filter((p) => p.kind === "point" && p.runId === LIVE_ID
    && new Date(p.endedAt).toDateString() === new Date(run.endedAt).toDateString()
    && p.endedAt <= run.endedAt && p.endedAt >= (run.startedAt || 0));
  return [...known, ...extra];
}

/*
 * A run's page also says which points were saved out of it on their own ("Reset time" -> Keep this
 * time). They are never folded into the run's numbers: the run is the record of the whole stretch,
 * these are copies of single tasks kept at the moment you reset them.
 */
function pointsOfRunHTML(run) {
  const pts = pointsSavedDuring(run);
  if (!pts.length) return "";
  return `<div class="ptHead ptSaved"><h4>Points saved from this run <span class="muted small">${pl(pts.length, "point")}</span></h4>
      <span class="muted small">Kept with "Reset time" - not counted twice in the run above.</span>
    </div>
    <ul class="looseList">${pts.map((p) => {
      const s = p.splits[0];
      if (!s) return "";
      return `<li class="looseRow" data-run="${esc(p.id)}">
        <span class="ptWhen">${dayTime(pointAt(p, s))}</span>
        <button type="button" class="lpName" data-open-task="${esc(keyOf(s.name))}" title="Open this task's page">${esc(s.name)}</button>
        <span class="ptNum num">${fmtLong(s.elapsed)}</span>
        <button type="button" class="ptOpen" data-open-run="${esc(p.id)}" title="Open this saved point">point →</button>
      </li>`;
    }).join("")}</ul>`;
}

/* Dev only: put a task into an existing run. */
function addToRunHTML(run) {
  const inRun = new Set(run.splits.map((s) => keyOf(s.name)));
  const opts = [];
  const seen = new Set();
  const push = (n) => {
    const k = keyOf(n);
    if (!n || inRun.has(k) || seen.has(k)) return;
    seen.add(k);
    opts.push(`<option value="${esc(n)}">${esc(n)}</option>`);
  };
  for (const r of [...runStore.runs].reverse()) for (const s of r.splits) push(s.name);
  for (const t of state.tasks) push(t.name);
  if (!opts.length) return `<p class="muted small">Every task you have is already in this run.</p>`;
  return `<div class="addPoint" data-run="${esc(run.id)}">
    <span class="label">Add a task to this run</span>
    <select id="addToRunTask" aria-label="Task to add">${opts.join("")}</select>
    <input id="addToRunActual" class="num" placeholder="actual m:ss" aria-label="Time spent">
    <input id="addToRunEst" class="num" placeholder="estimate m:ss (optional)" aria-label="Estimate">
    <button type="button" class="anMini" data-act="addToRun">Add</button>
    <span class="muted small">A run holds one point per task.</span>
  </div>`;
}

/* ---------- tags tab ---------- */
function tagSlices(M) {
  const groups = M.cur.tags;
  const total = groups.reduce((s, g) => s + g.total, 0) || 1;
  return groups.filter((g) => g.total > 0).map((g) => ({
    key: g.key,
    label: g.name,
    value: g.total,
    color: g.color ? tagColor(g.color) : "var(--muted)",
    tip: `${g.name}: ${fmtLong(g.total)} (${Math.round((g.total / total) * 100)}%)\n${pl(g.tasks, "task")} · ${pl(g.splits, "split")}`,
    legacy: false,
  }));
}
/* Tag colors are CSS variables in theme.css, so both themes stay readable. */
const tagColor = (id) => `var(--tag-${id})`;

function tagsHTML(M) {
  if (!M.cur.tasks.length) return emptyState(M);
  const slices = tagSlices(M);
  const untagged = M.cur.tags.find((g) => g.key === "__none__");
  const biggest = slices.slice().sort((a, b) => b.value - a.value)[0];
  return `<div class="panelHead"><h3>Where the time went</h3>
      <div class="panelTools"><span class="muted small">a split's time is shared between its tags</span></div></div>
    ${donutChart({ slices, title: "Time by tag" })}
    ${biggest ? `<p class="muted small">Biggest slice: <strong>${esc(biggest.label)}</strong>, ${Math.round((biggest.value / Math.max(1, slices.reduce((s, x) => s + x.value, 0))) * 100)}% of tracked time.</p>` : ""}
    ${untagged && untagged.total ? `<p class="muted small">${fmtLong(untagged.total)} was tracked on tasks with no tag.</p>` : ""}
    <div class="panelHead"><h3>Tags as filters</h3></div>
    <p class="muted small">Tap tags in the bar above the charts to narrow every section to them.</p>`;
}

/* ---------- picked task (touch-friendly stand-in for hover) ---------- */
const pickState = { key: null };
const touchFirst = () => (typeof matchMedia === "function" && matchMedia("(hover: none)").matches);

function pickHTML(M, e) {
  if (!e) return "";
  const m = taskMetric(e, M.v.chart);
  const over = e.est > 0 && e.mean > e.est;
  return `<span class="anPickName">${esc(e.name)}</span>` +
    `<span class="anPickStat"><b class="num">${esc(fmtLong(m.value))}</b> ${esc(m.label)}` + (e.est ? ` · est ${esc(fmtLong(e.est))}` : "") + `</span>` +
    `<span class="anPickStat muted">${pl(e.count, "run")} · avg ${esc(fmtLong(e.mean))} · best ${esc(fmtLong(e.best))}</span>` +
    (e.est ? `<span class="anPickStat ${over ? "behind" : "ahead"}">${over ? "▲ over" : "▼ under"} estimate by ${esc(fmtLong(Math.abs(e.mean - e.est)))}</span>` : "") +
    `<button type="button" class="anMini" data-open="${esc(e.key)}">Open task →</button>`;
}

/* ---------- render ---------- */
let lastModel = null;

export function renderAnalytics() {
  const M = model();
  lastModel = M;
  // Tiles and insights always describe the whole window, even when a tag filter narrows the
  // charts - a filtered headline would look like a drop for no visible reason.
  M.plain = M.v.tagKeys.length
    ? computeAnalytics({ runs: M.all, timeframe: M.v.timeframe, customRange: M.v.customRange, tagKeys: [], nowMs: M.A.nowMs }).current
    : M.cur;

  // Toolbar
  for (const b of $("#anTimeSeg").querySelectorAll("button")) {
    const on = b.dataset.tf === M.v.timeframe;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", String(on));
    b.tabIndex = on ? 0 : -1;
  }
  const custom = M.v.timeframe === "custom";
  $("#anCustomWrap").hidden = !custom;
  if (custom) {
    const [from, to] = M.A.ranges.current;
    if (from && !$("#anFrom").value) $("#anFrom").value = toISO(from);
    if (to && !$("#anTo").value) $("#anTo").value = toISO(to - 1);
  }
  $("#anCompareChk").checked = M.v.compare;
  $("#anCompareChk").disabled = !M.A.previous;
  $("#anRangeLabel").textContent = M.A.label;
  const liveTxt = M.cur.hasLive ? " · includes the run in progress" : "";
  // Points saved on their own are not runs (see core/stats.js runWeight): they get their own note.
  const looseN = M.cur.runs.filter((r) => r.kind === "point").length;
  const looseTxt = looseN ? ` · ${looseN} point${looseN === 1 ? "" : "s"} saved on their own` : "";
  $("#anStatLine").textContent = M.A.previous
    ? `${pl(M.cur.kpis.runs.count, "run")}${looseTxt} · compared with the ${M.v.compare ? "" : "(hidden) "}previous stretch${liveTxt}`
    : `${pl(M.cur.kpis.runs.count, "run")}${looseTxt}${liveTxt}`;

  // Tag filter: every tag carried by the history in the open window (not just the live tasks -
  // a library reload can leave tags in history that no current task has any more).
  const tags = historyTags(M.A.ranges.current, M.all, M.A.nowMs);
  const tagBtn = $("#anTagBtn");
  tagBtn.hidden = tags.length === 0;
  tagBtn.textContent = M.v.tagKeys.length ? `Tags · ${M.v.tagKeys.length}` : "Tags";
  tagBtn.classList.toggle("on", M.v.tagKeys.length > 0);
  $("#anTagPanel").hidden = !view.filtersOpen || !tags.length;
  tagBtn.setAttribute("aria-expanded", String(!$("#anTagPanel").hidden));
  $("#anTagList").innerHTML = tags.map((g) =>
    `<button type="button" class="tagOn ${g.color ? "c-" + g.color : "c-gray"}${view.tagKeys.has(g.key) ? " on" : ""}" data-key="${esc(g.key)}" aria-pressed="${view.tagKeys.has(g.key)}">` +
    `<i class="dot"></i>${esc(g.name)}</button>`).join("");
  $("#anTagClear").hidden = !M.v.tagKeys.length;

  // Tabs
  for (const t of document.querySelectorAll(".anTab")) {
    const on = t.dataset.tab === view.anTab;
    t.classList.toggle("on", on);
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
  }

  const body = $("#anBody");
  body.scrollTop = 0;
  updateExportSummary();
  showTipHints(M);
  // No history anywhere yet: skip the KPI row, which could only read zero, and show how to start.
  const firstVisit = !M.all.length;
  if (view.anTab === "trend") body.innerHTML = trendHTML(M);
  else if (view.anTab === "tags") body.innerHTML = tagsHTML(M);
  else body.innerHTML = (firstVisit ? "" : kpiHTML(M) + insightsHTML(M)) + overviewHTML(M)
    + (firstVisit || M.v.taskKey ? "" : insightFootnote(M));

  if (DEV()) markHistoryBinds(body);
  wire(M);
}

/*
 * Dev mode: make the recorded values clickable in place. Elements carry data-run / data-split so
 * a binding knows exactly which point it writes to.
 */
function markHistoryBinds(body) {
  for (const el of body.querySelectorAll("[data-bind]")) {
    if (!el.dataset.run) {
      const runEl = el.closest("[data-run]");
      if (runEl) el.dataset.run = runEl.dataset.run;
    }
    markBind(el, el.dataset.bind);
  }
}

/* Once per session, point at the things that are not obvious: hover/tap for numbers. */
function showTipHints(M) {
  if (M.A.current.empty) return; // no chart yet, so nothing to point at
  const KEY = "timerOrganizer.anHints";
  try { if (sessionStorage.getItem(KEY)) return; } catch { return; }
  toast("Hover or tap a bar to see its numbers. Press ? for what each figure means.", {
    type: "info",
    ms: 7000,
    action: { label: "Legend", run: () => $("#anHelp").click() },
  });
  try { sessionStorage.setItem(KEY, "1"); } catch {}
}

/* A short "what is off-track" caption under the overview, so the column legend has context. */
function insightFootnote(M) {
  if (!M.cur.off || M.cur.kpis.offShare === null) return "";
  return `<p class="muted small anFoot">Off-Track time (${fmtLong(M.cur.off)}, ${pct(M.cur.kpis.offShare)}) is time with no task selected. It is never mixed into the task totals above.</p>`;
}

/* ---------- navigation ---------- */
function openTask(key) {
  view.anTaskKey = key;
  view.anTab = "tasks";
  renderAnalytics();
}
function openRun(id) {
  view.anRunId = id;
  view.anTaskKey = null;
  view.anTab = "trend";
  renderAnalytics();
}

/* ---------- event wiring (re-bound on every render, the body is replaced) ---------- */
function wire(M) {
  const body = $("#anBody");

  for (const b of body.querySelectorAll("[data-task]")) {
    b.onclick = () => openTask(b.dataset.task);
    b.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openTask(b.dataset.task); } };
  }
  // Bars name a task: on touch show the number card, on desktop go straight to the task page.
  for (const b of body.querySelectorAll(".chart [data-key]")) {
    b.onclick = () => {
      if (!b.dataset.key || !lastModel) return;
      const e = lastModel.cur.tasks.find((x) => x.key === b.dataset.key);
      if (!e) return;
      if (touchFirst()) {
        pickState.key = e.key;
        const box = $("#anPick");
        if (box) { box.innerHTML = pickHTML(lastModel, e); box.classList.remove("empty"); }
        for (const bar of document.querySelectorAll(".chartBarsV .barRow, .chartBarsH .barRow")) {
          bar.classList.toggle("picked", bar === b);
        }
      } else {
        openTask(b.dataset.key);
      }
    };
    b.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        if (b.dataset.key && lastModel && lastModel.cur.tasks.some((x) => x.key === b.dataset.key)) {
          e.preventDefault();
          openTask(b.dataset.key);
        }
      }
    };
  }
  // A segment of a run's bar, or a task name on a run page -> that task's page.
  for (const b of body.querySelectorAll("[data-open-task]")) {
    const go = (e) => { if (e) e.stopPropagation(); openTask(b.dataset.openTask); };
    b.onclick = go;
    b.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } };
  }
  for (const b of body.querySelectorAll("[data-open-run]")) {
    b.onclick = (e) => { e.stopPropagation(); openRun(b.dataset.openRun); };
  }
  for (const b of body.querySelectorAll("[data-del-split]")) {
    b.onclick = (e) => { e.stopPropagation(); deletePoint(b.dataset.run, b.dataset.delSplit); };
  }
  // Dev: move one recorded point to another task, or split it out into a task of its own.
  for (const b of body.querySelectorAll("[data-move-split]")) {
    b.onclick = (e) => { e.stopPropagation(); movePointFlow(b.dataset.run, b.dataset.moveSplit); };
  }
  // Merge panel: tick tasks, choose the target, preview, confirm.
  for (const c of body.querySelectorAll("[data-merge-key]")) {
    c.onchange = () => {
      const k = c.dataset.mergeKey;
      if (c.checked) view.anMergeSel.add(k); else view.anMergeSel.delete(k);
      renderAnalytics();
    };
  }
  for (const t of body.querySelectorAll("[data-merge-target]")) {
    t.onclick = (e) => {
      e.preventDefault();
      // "Make target" = re-tick it last, which is what decides the target.
      const k = t.dataset.mergeTarget;
      view.anMergeSel.delete(k);
      view.anMergeSel.add(k);
      renderAnalytics();
    };
  }
  for (const b of body.querySelectorAll("[data-del]")) {
    b.onclick = () => deleteRunById(b.dataset.del);
  }

  const back = body.querySelector("#anBack");
  if (back) back.onclick = () => { view.anTaskKey = null; renderAnalytics(); };
  for (const id of ["#anForgetTask", "#anForgetTask2"]) {
    const b = body.querySelector(id);
    if (b) b.onclick = forgetSeries;
  }
  for (const b of body.querySelectorAll("[data-act]")) {
    const act = b.dataset.act;
    if (act === "backToRuns") b.onclick = () => { view.anRunId = null; renderAnalytics(); };
    else if (act === "delRun") b.onclick = deleteCurrentRun;
    else if (act === "newRun") b.onclick = createRunFlow;
    else if (act === "addToRun") b.onclick = addToCurrentRun;
    else if (act === "addPoint") b.onclick = addPointToTask;
    else if (act === "widen") b.onclick = () => setTimeframe("all");
    else if (act === "clearSearch") b.onclick = () => setSearch("");
    else if (act === "startMerge") b.onclick = startMerge;
    else if (act === "cancelMerge") b.onclick = () => { view.anMerging = false; view.anMergeSel.clear(); renderAnalytics(); };
    else if (act === "doMerge") b.onclick = doMergeFlow;
  }
  for (const b of body.querySelectorAll("[data-open]")) {
    b.onclick = () => openTask(b.dataset.open);
  }
  for (const b of body.querySelectorAll("[data-drill]")) {
    b.onclick = () => { view.anDrill[view.anTaskKey] = b.dataset.drill; renderAnalytics(); };
  }
  for (const b of body.querySelectorAll("[data-orient]")) {
    b.onclick = () => { saveViewPrefs({ anOrient: b.dataset.orient }); renderAnalytics(); };
  }
  for (const b of body.querySelectorAll("[data-mode]")) {
    b.onclick = () => { view.anNumMode = b.dataset.mode === "numbers"; renderAnalytics(); };
  }
  const chartSel = body.querySelector("#anChartSel");
  if (chartSel) chartSel.onchange = () => { saveViewPrefs({ anChart: chartSel.value }); renderAnalytics(); };
  const sortSel = body.querySelector("#anSortSel");
  if (sortSel) sortSel.onchange = () => { saveViewPrefs({ anSort: sortSel.value }); renderAnalytics(); };
  const search = body.querySelector("#anSearch");
  if (search) {
    search.oninput = () => setSearch(search.value);
    if (searchWasFocused) {
      const at = search.value.length;
      search.focus();
      try { search.setSelectionRange(at, at); } catch {}
      searchWasFocused = false;
    }
  }
}

/* ---------- destructive / dev actions ---------- */

/*
 * One recorded point is one fact in one run, and both pages are views of that same store, so
 * there is exactly one delete function. Deleting from a task page and deleting from a run page
 * therefore do the same thing, and a run emptied by it is removed rather than left as a shell.
 */
async function deletePoint(runId, splitId) {
  const run = findRun(runId);
  if (!run) return;
  const s = run.splits.find((x) => x.id === splitId);
  if (!s) return;
  const onlyOne = run.splits.length === 1;
  const msg = isLoosePoint(run)
    ? `Delete this saved point of "${s.name}" (${fmtLong(s.elapsed)})? No run is affected.`
    : onlyOne
      ? `Delete this point of "${s.name}" (${fmtLong(s.elapsed)})? It is the only task left in that run, so the run goes with it.`
      : `Delete this point of "${s.name}" (${fmtLong(s.elapsed)})? Its time is removed from the run's total.`;
  if (!(await ask(msg, "Delete point"))) return;
  const gone = deleteSplit(runId, splitId);
  if (!gone) return;
  if (view.anRunId === runId && gone.runRemoved) view.anRunId = null;
  renderAnalytics();
  toast(
    isLoosePoint(run)
      ? `Deleted the saved point of "${s.name}" (${fmtLong(s.elapsed)}).`
      : gone.runRemoved
        ? `Deleted "${s.name}" (${fmtLong(s.elapsed)}). That run was empty, so it was removed too.`
        : `Deleted "${s.name}" (${fmtLong(s.elapsed)}); the run is now ${fmtLong(gone.totalBefore - s.elapsed)}.`,
    {
      type: "success",
      action: {
        label: "Undo",
        run: () => {
          // If the run was swept, this rebuilds it, so undo never loses the run's date or reason.
          restoreSplit(runId, gone.split, { endedAt: gone.endedAt, reason: gone.reason });
          if (gone.runRemoved) view.anRunId = runId;
          renderAnalytics();
        },
      },
    }
  );
}

async function deleteCurrentRun() {
  const id = view.anRunId;
  if (!id) return;
  if (!(await ask("Delete this run from history? Everything it recorded goes with it.", "Delete run"))) return;
  deleteRun(id);
  view.anRunId = null;
  renderAnalytics();
  toast("Run deleted.", "success");
}

/* Delete one whole run from the list. */
async function deleteRunById(id) {
  if (!(await ask("Delete this run from history? Everything it recorded goes with it.", "Delete run"))) return;
  deleteRun(id);
  if (view.anRunId === id) view.anRunId = null;
  renderAnalytics();
  toast("Run deleted.", "success");
}

/* Dev: add a point to a task's series by picking the run it belongs in. */
async function addPointToTask() {
  const key = view.anTaskKey;
  if (!key) return;
  const runs = [...runStore.runs].reverse();
  if (!runs.length) { toast("There is no recorded run to add a point to.", "error"); return; }
  const bp = blueprintFor(key);
  const pick = await choose(
    `Add a "${bp.name}" point to which run?`,
    runs.slice(0, 5).map((r) => ({
      id: r.id,
      label: `${day(r.endedAt)} ${timeFull(r.endedAt)} · ${pl(r.splits.length, "task")}`,
      primary: r.splits.some((s) => keyOf(s.name) === key),
    }))
  );
  if (!pick) return;
  const actual = await askText(`Time for "${bp.name}" on the run of ${dayTime((findRun(pick) || {}).endedAt)}`, {
    value: toDurationInput(0), ok: "Save point",
  });
  if (actual === null) return;
  const elapsed = parseDuration(actual, "ms");
  if (elapsed === null) { toast("Use m:ss or h:mm:ss (or '25m').", "error"); return; }
  const res = addSplit(pick, { name: bp.name, est: bp.est, elapsed, done: true, tags: bp.tags, taskId: bp.taskId });
  if (res.error) { toast(res.error, "error"); return; }
  renderAnalytics();
  toast(`Added "${bp.name}".`, "success");
}

/* dev: focus a field for a human, used after a run is created */
function readPointForm() {
  const name = $("#addToRunTask") ? $("#addToRunTask").value : "";
  const bp = blueprintFor(name);
  const actualRaw = ($("#addToRunActual") && $("#addToRunActual").value.trim()) || "";
  const estRaw = ($("#addToRunEst") && $("#addToRunEst").value.trim()) || "";
  const elapsed = actualRaw ? parseDuration(actualRaw, "ms") : 0;
  const est = estRaw ? parseDuration(estRaw, "ms") : bp.est;
  return { name, bp, elapsed, est };
}

/* Dev: the "add a task to this run" form on the run page. */
function addToCurrentRun() {
  const box = $("#addToRunTask") && $("#addToRunTask").closest(".addPoint");
  if (!box) return;
  const { name, bp, elapsed, est } = readPointForm();
  if (elapsed === null || est === null) { toast("Use m:ss or h:mm:ss (or '25m').", "error"); return; }
  const res = addSplit(box.dataset.run, { name, est, elapsed, done: true, tags: bp.tags, taskId: bp.taskId });
  if (res.error) { toast(res.error, "error"); return; }
  renderAnalytics();
  toast(`Added "${name}" to this run.`, "success");
}

/* Dev: create a run, optionally backdated, and drop straight into adding its first task. */
async function createRunFlow() {
  // Two questions, two plain prompts. The second one is only asked once the first has resolved,
  // so a dialog left open by an earlier step can never swallow the answer.
  const name = await askText("What ended this run? (a word to label it)", {
    value: SAVE_REASONS.manual, ok: "Next", max: 40,
  });
  if (name === null) return;
  const when = await askText("When did this run happen?", {
    value: toDateTimeInput(Date.now()), placeholder: "YYYY-MM-DD HH:MM", ok: "Create run", max: 24,
  });
  if (when === null) return;
  const endedAt = fromDateTimeInput(when);
  if (endedAt === null) { toast("Use YYYY-MM-DD HH:MM.", "error"); return; }
  const run = createRun({ endedAt, reason: name });
  view.anRunId = run.id;
  view.anTab = "trend";
  renderAnalytics();
  const input = $("#addToRunTask");
  if (input) input.focus();
  toast("Run created. Add its first task below - an empty run is removed when you leave it.", { type: "success", ms: 6000 });
}

/* Delete every recorded point for one task, across all its runs. */
async function forgetSeries() {
  const key = view.anTaskKey;
  if (!key) return;
  const name = (lastModel && lastModel.cur.tasks.find((x) => x.key === key) || { name: key }).name;
  const hits = [];
  for (const run of runStore.runs) {
    for (const s of run.splits) if (keyOf(s.name) === key) hits.push({ runId: run.id, split: s });
  }
  if (!hits.length) { toast("Nothing to delete.", "info"); return; }
  const total = hits.reduce((sum, h) => sum + h.split.elapsed, 0);
  const runCount = new Set(hits.map((h) => h.runId)).size;
  if (!(await ask(
    `Delete all ${hits.length} recorded point${hits.length === 1 ? "" : "s"} for "${name}" (${fmtLong(total)} in ${runCount} run${runCount === 1 ? "" : "s"})? The time leaves those runs, and any run left empty is deleted.`,
    "Delete all"))) return;
  const res = deleteEveryPointFor(key);
  view.anTaskKey = null;
  if (view.anRunId && !findRun(view.anRunId)) view.anRunId = null;
  renderAnalytics();
  toast(
    `Deleted ${pl(res.removed.length, "point")} for "${name}"` +
    (res.runsRemoved ? `, plus ${pl(res.runsRemoved, "run that was left empty", "runs that were left empty")}.` : "."),
    { type: "success" }
  );
}

/* ---------- merge tasks ---------- */

/* Series that are still worth merging: two names, at least one point between them. */
function startMerge() {
  const tasks = (lastModel ? lastModel.cur.tasks : []).filter((e) => e.count > 0);
  if (tasks.length < 2) {
    toast("There is only one task with recorded points in this timeframe, so there is nothing to merge.", "info");
    return;
  }
  view.anMerging = true;
  view.anMergeSel = new Set();
  renderAnalytics();
}

async function doMergeFlow() {
  const picked = [...view.anMergeSel];
  if (picked.length < 2) return;
  const targetKey = picked[picked.length - 1];
  const M = lastModel;
  const byKey = new Map((M ? M.cur.tasks : []).map((e) => [e.key, e]));
  const target = byKey.get(targetKey);
  if (!target) return;
  const sources = picked.filter((k) => k !== targetKey).map((k) => byKey.get(k)).filter(Boolean);

  // All history is searched, not only the window: merging is a statement about the series.
  let points = 0;
  for (const run of runStore.runs) points += run.splits.filter((s) => picked.includes(keyOf(s.name))).length;
  const ok = await ask(
    `Merge ${pl(sources.length, "task")} into “${target.name}”? ${pl(points, "point")} are involved: each source point joins the series, ` +
    `and it is averaged with the target's point when the same run has both. This changes recorded history and can be undone.`,
    "Merge"
  );
  if (!ok) return;

  const snap = snapshotHistory();
  const res = mergeTaskPoints(sources.map((e) => e.name), target.name);
  // Joining two spellings into one series is exactly what a rename records, and it keeps the
  // merged series under the name it now has.
  for (const e of sources) setAlias(e.name, target.name);
  // The live task list follows history, or a merged source would re-appear the next time it is
  // recorded. A source still on the timer becomes the target task: it takes the target's
  // estimate and tags and the target's name (its id stays, so a running segment is untouched).
  const liveTarget = state.tasks.find((t) => keyOf(t.name) === targetKey);
  const liveSources = sources.map((e) => state.tasks.find((t) => keyOf(t.name) === e.key)).filter(Boolean);
  const hero = liveSources[0] || null;
  if (hero) {
    mutate(() => {
      const drop = new Set();
      if (liveTarget && liveTarget.id !== hero.id) drop.add(liveTarget.id);
      for (const t of liveSources.slice(1)) drop.add(t.id);
      state.tasks = state.tasks.filter((t) => !drop.has(t.id));
      hero.name = target.name;
      hero.est = liveTarget ? liveTarget.est : hero.est;
      hero.tags = (liveTarget ? liveTarget.tags : hero.tags).map((g) => ({ ...g }));
      // The selection only moves when it pointed at a task that is gone; a task that is on the
      // clock is either the hero itself (which keeps its id) or never selected in the first place.
      if (state.selectedId && drop.has(state.selectedId)) state.selectedId = hero.id;
    });
  }

  view.anMerging = false;
  view.anMergeSel.clear();
  if (view.anTaskKey && !(M && M.cur.tasks.some((e) => e.key === view.anTaskKey))) view.anTaskKey = null;
  renderAnalytics();
  refresh();
  toast(
    `Merged ${pl(sources.length, "task")} into “${target.name}”: ${res.moved} moved, ${res.merged} averaged with an existing point from the same run.`,
    {
      type: "success",
      ms: 8000,
      action: { label: "Undo", run: () => { restoreHistory(snap); renderAnalytics(); refresh(); toast("Merge undone.", "success"); } },
    }
  );
}

const keyName = (k) => String(k || "");
const nameKeyOf = (t) => keyName(t && t.name);

/* ---------- move one recorded point (dev mode) ---------- */

/*
 * Where should a point go? The choice is between every other task series and a brand new one.
 * Moving onto a task that already has a point in that run is a duplicate - the caller asks
 * before averaging, because that is the one case that changes a number that already existed.
 */
async function movePointFlow(runId, splitId) {
  if (!DEV()) return;
  const run = findRun(runId);
  const point = run && run.splits.find((s) => s.id === splitId);
  if (!run || !point) { toast("That point is no longer there.", "error"); return; }
  const fromKey = keyOf(point.name);

  // Every series the point could join, newest name first.
  const names = new Map();
  for (let i = runStore.runs.length - 1; i >= 0; i--) {
    for (const s of runStore.runs[i].splits) if (keyOf(s.name) !== fromKey && !names.has(keyOf(s.name))) names.set(keyOf(s.name), s.name);
  }
  for (const t of state.tasks) if (keyOf(t.name) !== fromKey && !names.has(keyOf(t.name))) names.set(keyOf(t.name), t.name);

  const NEW = "__new_task__";
  const items = [
    ...names.values() ? [...names].map(([k, n]) => ({
      id: k,
      label: esc(n),
      sub: `existing task${run.splits.some((s) => keyOf(s.name) === k) ? " · already has a point in this run (they will be averaged)" : ""}`,
    })) : [],
    { id: NEW, label: "＋ New task", sub: "split it out into a task of its own" },
  ];
  const res = await picker(
    `Move “${point.name}” (${fmtLong(point.elapsed)} on ${dayTime(run.endedAt)}) to…`,
    { items, ok: "Next", min: 1, minMsg: "Pick where the point goes." }
  );
  if (!res) return;

  let toName = null;
  let splitOut = res.ids[0] === NEW;
  if (splitOut) {
    const name = await askText("Name the new task", { value: point.name, ok: "Next", max: 80 });
    if (name === null) return;
    toName = name;
    splitOut = true;
  } else {
    toName = [...names].find(([k]) => k === res.ids[0])?.[1];
  }
  if (!toName) return;

  // Time, estimate and tags carry over; they can be changed before the move is made.
  const dur = await askText(`Time for “${toName}” (m:ss, h:mm:ss or '25m')`, {
    value: toDurInput(point.elapsed), ok: "Next", max: 24,
  });
  if (dur === null) return;
  const elapsed = parseDur(dur, "ms");
  if (elapsed === null) { toast("Use m:ss or h:mm:ss (or '25m').", "error"); return; }
  const estRaw = await askText(`Estimate for “${toName}” (optional)`, {
    value: point.est ? toDurInput(point.est) : "", placeholder: "m:ss", ok: "Done", max: 24,
  });
  if (estRaw === null) return;
  const est = estRaw.trim() ? parseDur(estRaw, "ms") : null;
  if (est === null && estRaw.trim()) { toast("Use m:ss or h:mm:ss (or '25m').", "error"); return; }
  const tags = point.tags || [];

  if (splitOut) {
    const snap = snapshotHistory();
    const out = splitPointToTask(runId, splitId, { name: toName });
    if (out.error) { toast(out.error, "error"); return; }
    // The new run holds the point with the time just typed.
    updateSplit(out.newRun.id, out.split.id, { elapsed, est: est ?? point.est, tags });
    if (view.anRunId === runId && out.fromRunRemoved) view.anRunId = out.newRun.id;
    renderAnalytics();
    toast(`Split “${point.name}” out into “${toName}” as its own point.`, {
      type: "success",
      action: { label: "Undo", run: () => { restoreHistory(snap); renderAnalytics(); toast("Split undone.", "success"); } },
    });
    return;
  }

  // Ask before the one case that changes a number that already exists: a duplicate in this run.
  const probe = moveSplit(runId, splitId, { name: toName, keep: true });
  if (probe.error && !probe.conflict) { toast(probe.error, "error"); return; }
  if (probe.conflict) {
    const twin = probe.twin;
    const okConfirm = await ask(
      `“${toName}” already has a point in that run (${fmtLong(twin.elapsed)}). Move “${point.name}” (${fmtLong(point.elapsed)}) onto it? ` +
      `The two are averaged, so the run keeps one point of ${fmtLong(Math.round((twin.elapsed + point.elapsed) / 2))}.`,
      "Average them"
    );
    if (!okConfirm) return;
  }
  const snap = snapshotHistory();
  // The time and estimate the user typed ride along with the move, so there is one write.
  const out = moveSplit(runId, splitId, { name: toName, est: est === null ? undefined : est, elapsed, tags });
  if (!out.ok) {
    // The point was already edited or removed under us: nothing to move.
    toast(out.error || "Could not move that point.", "error");
    return;
  }
  renderAnalytics();
  toast(
    out.merged
      ? `“${point.name}” joined “${out.to}”: the two points are now one, ${fmtLong(out.split.elapsed)}.`
      : `Moved “${point.name}” to “${out.to}”.`,
    {
      type: "success",
      action: { label: "Undo", run: () => { restoreHistory(snap); renderAnalytics(); toast("Move undone.", "success"); } },
    }
  );
}

/* Small bridges into the modules that own live state / the main list, imported lazily so this
 * module keeps its one-way dependencies (analytics already imports state; render is a cycle). */

/* Search re-renders the body, so remember the field still had focus to type continuously. */
let searchWasFocused = false;
function setSearch(text) {
  view.search = text;
  searchWasFocused = true;
  renderAnalytics();
}

function setTimeframe(id) {
  // A custom range starts from the last 30 days so the date pickers are never empty.
  if (id === "custom" && !$("#anFrom").value) $("#anFrom").value = toISO(Date.now() - 29 * 86400000);
  if (id === "custom" && !$("#anTo").value) $("#anTo").value = toISO(Date.now());
  saveViewPrefs({ anTimeframe: id });
  renderAnalytics();
}

const toISO = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/* "YYYY-MM-DD HH:MM" for the dev editors. Local time on purpose: it is the time you remember. */
const toDateTimeInput = (ms) => {
  if (!ms) return "";
  const d = new Date(ms);
  const p2 = (n) => String(n).padStart(2, "0");
  return `${toISO(ms)} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
};
/* Accepts "YYYY-MM-DD HH:MM", a bare date, or an ISO string. Returns epoch ms or null. */
function fromDateTimeInput(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), 0, 0);
    return Number.isFinite(d.getTime()) ? d.getTime() : null;
  }
  const t = Date.parse(raw.replace(" ", "T"));
  return Number.isFinite(t) ? t : null;
}

/* ---------- tooltips ----------
 * One floating bubble for the whole dialog. Positioned against the dialog box, and flipped
 * above the row when it would run off the bottom. Touch users get the same content from the
 * per-bar chips and the numbers view, so nothing depends on hover.
 */
// Hides the tooltip when the DOM it described is replaced by a render.
let hideTip = () => {};
const bodyObserver = new MutationObserver(() => hideTip());

function initTip() {
  const tip = $("#anTip");
  const dlg = $("#analyticsDlg");
  if (!tip || !dlg) return;

  const show = (target) => {
    const html = target.dataset.tip;
    if (!html) { hide(); return; }
    tip.innerHTML = html.split("\n").map((l) => `<span class="tipLine">${l}</span>`).join("");
    tip.hidden = false;
    const box = target.getBoundingClientRect();
    const db = dlg.getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = box.left + box.width / 2 - tw / 2 - db.left + dlg.scrollLeft;
    left = clamp(left, 8, dlg.clientWidth - tw - 8);
    let top = box.top - db.top - th - 8 + dlg.scrollTop;
    if (top < 0) top = box.bottom - db.top + 8 + dlg.scrollTop;
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    tip.dataset.for = target.dataset.key || "";
  };
  const hide = () => { tip.hidden = true; delete tip.dataset.for; };

  dlg.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const t = e.target.closest("[data-tip]");
    if (t) show(t);
  });
  dlg.addEventListener("pointerout", (e) => {
    const t = e.target.closest("[data-tip]");
    if (t && !t.contains(e.relatedTarget)) hide();
  });
  dlg.addEventListener("scroll", hide, true);
  // Keyboard focus gets the same detail as hover.
  dlg.addEventListener("focusin", (e) => {
    const t = e.target.closest("[data-tip]");
    if (t) show(t); else hide();
  });
  dlg.addEventListener("focusout", hide);
  hideTip = hide;
  bodyObserver.observe($("#anBody"), { childList: true });
}

/* ---------- export ---------- */
function updateExportSummary() {
  const el = $("#anExportSummary");
  if (!el || !lastModel) return;
  el.textContent = `${lastModel.A.label} · ${pl(exportRuns(lastModel).length, "run")}`;
}

function downloadText(text, filename, mime) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* The runs the current timeframe covers (and the open task or run, if any). */
function exportRuns(M) {
  let data = runsInRange(M.all, M.A.ranges.current, M.A.nowMs);
  if (M.v.runId) data = data.filter((r) => r.id === M.v.runId);
  else if (M.v.taskKey) data = data.filter((r) => r.splits.some((s) => keyOf(s.name) === M.v.taskKey));
  return data;
}

function doExport() {
  const M = lastModel || model();
  const format = $("#anFormat").value;
  const spec = EXPORT_FORMATS.find((f) => f.id === format) || EXPORT_FORMATS[0];
  const scope = $("#anScope").value;
  const data = exportRuns(M);
  if (!data.length) { toast("Nothing in this timeframe to export.", "error"); return; }
  const run = M.v.runId ? data.find((r) => r.id === M.v.runId) : null;
  const title = run
    ? `Timer analytics — run of ${day(run.endedAt)}`
    : M.v.taskKey ? `Timer analytics — ${M.v.taskKey}` : `Timer analytics — ${M.A.label}`;
  try {
    const text = buildExport(format, scope, data, groupByTask(data), { title });
    downloadText(text, `timer-analytics-${toISO(Date.now())}.${spec.ext}`, spec.mime);
    toast(`Exported ${spec.label} (${pl(data.length, "run")}).`, "success");
  } catch (err) {
    toast("Export failed: " + err.message, "error");
  }
}

/* Text summary for the clipboard - handy for pasting into a note or a message. */
function summaryText(M) {
  const k = M.cur.kpis;
  const lines = [
    `Timer analytics - ${M.A.label}`,
    `Tracked ${fmtLong(k.time.total)} across ${pl(M.cur.tasks.length, "task")} in ${pl(k.runs.count, "run")}` +
      (k.offShare !== null ? ` (+${fmtLong(k.time.offTrack)} off-track, ${pct(k.offShare)})` : ""),
    "",
    ...M.cur.tasks.map((e) => `${e.name}: ${fmtLong(e.total)} total, avg ${fmtLong(e.mean)}, best ${fmtLong(e.best)}, ${pl(e.count, "run")}`),
  ];
  return lines.join("\n");
}

async function copySummary() {
  const M = lastModel || model();
  const text = summaryText(M);
  try {
    await navigator.clipboard.writeText(text);
    toast("Summary copied.", "success");
  } catch {
    // Clipboard is permission-gated on some browsers; a prompt is the honest fallback.
    try { window.prompt("Copy the summary:", text); } catch {}
  }
}

/* ---------- init ---------- */
let helpOpen = false;

export function initAnalytics() {
  $("#analyticsBtn").onclick = () => openAnalytics();
  $("#anClose").onclick = () => $("#analyticsDlg").close();
  $("#anHelp").onclick = () => $("#anHelpDlg").showModal();
  $("#anFormat").innerHTML = EXPORT_FORMATS.map((s) => `<option value="${s.id}">${s.label}</option>`).join("");
  $("#anScope").innerHTML = EXPORT_SCOPES.map((s) => `<option value="${s.id}">${s.label}</option>`).join("");
  $("#anScope").value = "both";

  // Timeframe segmented control
  const seg = $("#anTimeSeg");
  seg.innerHTML = TIMEFRAMES.map((t) =>
    `<button type="button" role="radio" aria-checked="false" data-tf="${t.id}" tabindex="-1">${t.label}</button>`).join("");
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("[data-tf]");
    if (b) setTimeframe(b.dataset.tf);
  });
  // Left/right arrows move within the radio group, as expected of a segmented control.
  seg.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const list = [...seg.querySelectorAll("button")];
    const i = list.findIndex((b) => b.dataset.tf === (lastModel ? lastModel.v.timeframe : prefs.anTimeframe));
    const next = list[(i + (e.key === "ArrowRight" ? 1 : list.length - 1)) % list.length];
    if (next) { setTimeframe(next.dataset.tf); next.focus(); }
  });

  const onRange = () => {
    if (prefs.anTimeframe === "custom") renderAnalytics();
  };
  $("#anFrom").onchange = onRange;
  $("#anTo").onchange = onRange;

  $("#anCompareChk").onchange = (e) => { saveViewPrefs({ anCompare: e.target.checked }); renderAnalytics(); };

  $("#anTagBtn").onclick = () => { view.filtersOpen = !view.filtersOpen; renderAnalytics(); };
  $("#anTagClear").onclick = () => { view.tagKeys.clear(); renderAnalytics(); };
  $("#anTagList").addEventListener("click", (e) => {
    const b = e.target.closest("[data-key]");
    if (!b) return;
    if (view.tagKeys.has(b.dataset.key)) view.tagKeys.delete(b.dataset.key); else view.tagKeys.add(b.dataset.key);
    renderAnalytics();
  });

  document.querySelectorAll(".anTab").forEach((t) => {
    t.onclick = () => { view.anTab = t.dataset.tab; view.anTaskKey = null; view.anRunId = null; renderAnalytics(); };
  });
  // Arrow keys move between tabs (roving tabindex).
  document.querySelector(".anTabs").addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const list = [...document.querySelectorAll(".anTab")];
    const i = list.indexOf(document.activeElement);
    if (i < 0) return;
    const next = list[(i + (e.key === "ArrowRight" ? 1 : list.length - 1)) % list.length];
    next.click(); next.focus();
  });

  $("#anExport").onclick = doExport;
  $("#anCopy").onclick = copySummary;
  const updSummary = () => { $("#anExportSummary").textContent = lastModel ? `${lastModel.A.label} · ${pl(exportRuns(lastModel).length, "run")}` : ""; };
  $("#analyticsDlg").querySelector(".anExport").addEventListener("toggle", updSummary);

  $("#anClear").onclick = async () => {
    if (!(await ask("Delete all run history? This can't be undone (analytics only; your tasks stay).", "Delete all"))) return;
    clearRuns();
    view.anTaskKey = null;
    view.anRunId = null;
    renderAnalytics();
    toast("History cleared.", "success");
  };

  $("#anHelp").onclick = () => { helpOpen = true; $("#anHelpDlg").showModal(); };
  $("#anHelpClose").onclick = $("#anHelpOk").onclick = () => { helpOpen = false; $("#anHelpDlg").close(); };
  $("#anHelpDlg").addEventListener("close", () => {
    helpOpen = false;
    if ($("#analyticsDlg").open) $("#anHelp").focus();
  });

  $("#anBody").addEventListener("keydown", onBodyKey);
  $("#analyticsDlg").addEventListener("keydown", onDlgKey);

  initTip();
  // Refresh while open so a running timer's history entry stays current.
  onRunsChange(() => { if ($("#analyticsDlg").open) renderAnalytics(); });
  onAliasesChange(() => { if ($("#analyticsDlg").open) renderAnalytics(); });
  $("#analyticsDlg").addEventListener("close", () => { view.anTipKey = null; });
}

/* Dialog-level keys: 1-3 switch sections, / focuses the task search, ? opens the legend. */
function onDlgKey(e) {
  if (helpOpen) return;
  if (e.target.closest && e.target.closest("input, textarea, select, .bindInput")) return;
  const idx = { "1": "tasks", "2": "trend", "3": "tags" }[e.key];
  if (idx) {
    e.preventDefault();
    view.anTab = idx; view.anTaskKey = null; view.anRunId = null; renderAnalytics();
    document.querySelector(`.anTab[data-tab="${idx}"]`).focus();
    return;
  }
  if (e.key === "/") {
    e.preventDefault();
    const box = $("#anSearch");
    if (box) box.focus(); else if (view.anTab !== "tasks") { view.anTab = "tasks"; renderAnalytics(); setTimeout(() => $("#anSearch") && $("#anSearch").focus(), 0); }
    return;
  }
  if (e.key === "?") { e.preventDefault(); $("#anHelp").click(); }
}

/* Escape steps back a page (run -> run list, task -> overview). */
function onBodyKey(e) {
  if (e.key !== "Escape") return;
  if (view.anMerging) { e.preventDefault(); view.anMerging = false; view.anMergeSel.clear(); renderAnalytics(); return; }
  if (view.anRunId) { e.preventDefault(); view.anRunId = null; renderAnalytics(); return; }
  if (view.anTaskKey) { e.preventDefault(); view.anTaskKey = null; renderAnalytics(); }
}

export function openAnalytics() {
  renderAnalytics();
  const dlg = $("#analyticsDlg");
  if (!dlg.open) dlg.showModal();
  const on = document.querySelector(".anTab.on");
  if (on) on.focus({ preventScroll: true });
}

/* Re-exported for tests / other modules that want the same summary text. */
export { summaryText as _summaryText };
