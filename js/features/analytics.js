// Analytics dialog: charts for every number, with a timeframe you can change and a drill-down
// per task. All the maths lives in core/stats.js and all the drawing in features/charts.js;
// this module only decides what to show and wires it up.
import { $ } from "../core/dom.js";
import { state } from "../core/state.js";
import { view } from "../core/view.js";
import { EXPORT_FORMATS, EXPORT_SCOPES } from "../core/constants.js";
import { allRuns, deleteRun, clearRuns, onRunsChange } from "../core/runs.js";
import { reasonLabel } from "../core/reasons.js";
import { tagKey } from "../core/tagdata.js";
import { esc } from "../core/util.js";
import {
  TIMEFRAMES, TASK_SORTS, CHART_TARGETS, isTimeframe, rangeFor, runsInRange, computeAnalytics, sortTasks, groupByTask,
  insights, noteParts, fmtChange, fmtSigned, fmtLongish, fmtSeries, streaks, hourHistogram, windowStats,
} from "../core/stats.js";
import { barsChart, lineChart, donutChart, sparkline, progressBar } from "./charts.js";
import { buildExport } from "./exporter.js";
import { ask } from "../ui/dialogs.js";
import { toast } from "../ui/toast.js";
import { prefs, savePrefs } from "./prefs.js";
import { allTagsInUse } from "./tags.js";

/* ---------- small helpers ---------- */
// History numbers are whole seconds; never print a timed task as "0:00" - show "<10s" instead.
const fmtLong = fmtLongish;
const day = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "—");
const dayFull = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : "—");
const pct = (x) => Math.round(x * 100) + "%";
const pl = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const short = (s, n = 18) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const streakLabel = (n) => (n >= 7 ? `${n} days` : `${n} d`);
/* Green when better, red when worse. 'up' = a rise is good (time tracked), 'down' = a rise is bad. */
const tone = (delta, goodWhen = "up") => {
  if (!delta) return "flat";
  return (goodWhen === "up" ? delta > 0 : delta < 0) ? "good" : "bad";
};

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

const deltaOf = (a, b) => (b > 0 ? (a - b) / b : null);
// Lets the KPI row read the previous window without re-deriving it.

function kpiHTML(M) {
  const { prev } = M;
  const cur = M.plain;
  const k = cur.kpis, kp = prev && prev.kpis ? prev.kpis : null;

  const tiles = [];

  // 1. Tracked time - the headline. Sparkline of the same window's daily time.
  // M.trend is the *filtered* series so the sparkline matches the charts below; on an
  // unfiltered view M.plain.trend is the same thing.
  const sparkVals = (M.trend || cur.trend).map((b) => b.splits);
  tiles.push(tile({
    label: "Tracked time",
    value: fmtLong(k.time.total),
    sub: cur.tasks.length ? `${pl(cur.tasks.length, "task")}` : "no tasks in range",
    // No percentage growth from (or down to) nothing: "+100%" over an empty window is noise.
    delta: kp && kp.time.total > 0 && k.time.total > 0 ? deltaOf(k.time.total, kp.time.total) : null,
    deltaTone: tone(kp && kp.time.total > 0 && k.time.total > 0 ? deltaOf(k.time.total, kp.time.total) : 0, "neutral"),
    deltaLabel: "vs the previous stretch",
    visual: sparkVals.some((x) => x > 0) ? sparkline({ values: sparkVals }) : "",
  }));

  // 2. Estimate accuracy - how close runs land to plan. Lower is better.
  const acc = k.accuracy;
  // With a tag filter on, the previous window must be filtered the same way - otherwise the
  // delta measures the filter, not a change over time.
  const accP = M.prev ? (M.prev.kpis.accuracy || null) : null;
  // The share of timed tasks that land within 10% of plan, compared with the previous stretch.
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

/* ---------- per-task chart ---------- */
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
  if (!M.all.length) return firstVisitHTML(M);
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
function firstVisitHTML(M) {
  const live = allRuns().some((r) => r.live);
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

/* ---------- per-task detail (drill-down) ---------- */
const DRILLS = [
  { id: "time", label: "Time per run" },
  { id: "pace", label: "Per-day pace" },
  { id: "compare", label: "Estimate vs actual" },
];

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
    // One scale for the whole list, so bar lengths compare across rows: the estimate bar is
    // always the same length and the actual bar reads as longer (amber, over) or shorter (green).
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
      </div>
      <div class="detailActions">
        <button type="button" class="anMini danger" id="anForget">Delete history</button>
      </div>
    </div>
    <div class="anSeg smallSeg" role="tablist" aria-label="Chart">` +
      DRILLS.map((d) => `<button type="button" role="tab" aria-selected="${d.id === drill}" class="${d.id === drill ? "on" : ""}" data-drill="${d.id}">${d.label}</button>`).join("") +
    `</div>
    <div class="detailChart">${chartHTML}</div>
    <div class="statGrid">${stats.map(([k, v]) => `<div><span class="label">${k}</span><span class="num">${esc(v)}</span></div>`).join("")}</div>
    <h4>Recent runs</h4>
    <ul class="runLines">${e.runs.slice(-12).reverse().map((r) =>
      `<li><span class="muted">${day(r.at)} · ${esc(reasonLabel(r.live ? "in progress" : "recorded"))}</span><span class="num">${fmtLong(r.value)}</span>` +
      `<span class="${r.value > r.est ? "behind" : "ahead"}">${fmtSigned(r.value - r.est)}</span></li>`
    ).join("")}</ul>
    <details><summary class="muted small">Housekeeping</summary>
      <p class="muted small">Renaming a task in the task editor rewrites old history, so the series follows it.</p>
      <div class="row"><button type="button" id="anForget2" class="danger">Delete this task's history</button></div>
    </details>
  </section>`;
}

function DETAIL_MISSING(M) {
  const all = M.all;
  const known = all.some((r) => r.splits.some((s) => s.name === M.v.taskKey));
  return `<div class="anEmpty"><p>${known
    ? `"${esc(M.v.taskKey)}" has no runs inside ${esc(M.A.label)}.`
    : `"${esc(M.v.taskKey)}" is no longer in your history.`}</p>
    <button type="button" class="anMini" id="anBack">← All tasks</button></div>`;
}

/* ---------- overview tab ---------- */
function overviewHTML(M) {
  if (!M.cur.tasks.length && !M.cur.off) return emptyState(M);
  if (M.v.taskKey) return detailHTML(M);

  const head = `<div class="panelHead">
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
      </div>
    </div>
    <div class="panelFilter">
      <input id="anSearch" type="search" value="${esc(M.v.search)}" placeholder="Find a task or tag" aria-label="Find a task" autocomplete="off">
      ${M.searching ? `<span class="muted small">${M.rows.length} of ${M.cur.tasks.length} matching</span>` : ""}
    </div>`;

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
  // The card starts empty and fills when a task is picked (tap on touch, click on desktop).
  const picked = M.rows.find((e) => e.key === pickState.key) || null;
  return head + body + legend + (M.rows.length
    ? `<div id="anPick" class="anPick${picked ? "" : " empty"}" aria-live="polite">${picked ? pickHTML(M, picked) : `<span class="muted">Select a bar to see its numbers.</span>`}</div>`
    : "");
}

/* ---------- trend tab ---------- */
function trendHTML(M) {
  const { cur, prev } = M;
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
  const spanDays = M.cur.kpis.activeOf;

  const hourBars = hourBarsHTML(M);

  return `<div class="panelHead"><h3>Tracked time per day</h3>
      <div class="panelTools"><span class="muted small">${pl(days.length, "active day")} in this range</span></div>
    </div>
    ${lineChart({ points: pts, title: "Tracked time per day", height: 220 })}
    <div class="miniStats">
      <div><span class="label">Avg active day</span><span class="num">${fmtLong(avgDay)}</span></div>
      <div><span class="label">Biggest day</span><span class="num">${best ? fmtLong(best.splits) : "—"}</span></div>
      <div><span class="label">Streak now</span><span class="num">${streakLabel(st.current)}</span><span class="sub">best ${streakLabel(st.best)}</span></div>
      <div><span class="label">Runs completed</span><span class="num">${cur.runs.filter((r) => !r.live).length}</span></div>
    </div>
    <div class="panelHead"><h3>Time of day</h3><div class="panelTools"><span class="muted small">when you are tracking</span></div></div>
    ${hourBars}
    ${prev && M.v.compare ? compareStrip(M) : ""}`;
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

/* Compare the window with the one before it, bar by bar. */
function compareStrip(M) {
  const { cur, prev } = M;
  if (!prev || !prev.kpis) return "";
  const rows = [
    ["Tracked time", cur.kpis.time.total, prev.kpis.time.total, fmtLong],
    ["Off-Track", cur.kpis.time.offTrack, prev.kpis.time.offTrack, fmtLong],
    ["Runs", cur.kpis.runs.count, prev.kpis.runs.count, String],
  ];
  return `<div class="panelHead"><h3>Versus previous stretch</h3><div class="panelTools"><span class="muted small">same length, just before</span></div></div>
    <table class="cmpTable"><thead><tr><th>Metric</th><th>This</th><th>Previous</th><th>Change</th></tr></thead><tbody>` +
    rows.map(([label, a, b, f]) => {
      const d = deltaOf(a, b);
      return `<tr><td>${label}</td><td class="num">${f(a)}</td><td class="num muted">${f(b)}</td>` +
        `<td class="${d === null ? "muted" : d > 0 ? "up" : d < 0 ? "down" : "muted"}">${d === null ? "—" : (d > 0 ? "▲ " : d < 0 ? "▼ " : "• ") + fmtChange(Math.abs(d))}</td></tr>`;
    }).join("") + `</tbody></table>`;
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

/* ---------- runs tab ---------- */
function runsHTML(M) {
  const list = M.cur.runs.slice().sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0));
  if (!list.length) return emptyState(M);
  const total = list.reduce((s, r) => s + (r.total || 0), 0);
  return `<div class="panelHead"><h3>Runs in this range</h3>
      <div class="panelTools"><span class="muted small">${pl(list.length, "run")} · ${fmtLong(total)} total</span></div></div>
    <ul class="runList runListNew">` + list.map((r) => {
      const timed = r.splits.reduce((s, x) => s + x.elapsed, 0);
      const top = r.splits.slice().sort((a, b) => b.elapsed - a.elapsed).slice(0, 4);
      return `<li class="${r.live ? "live" : ""}">
        <div class="runTop">
          <span class="runDate">${dayFull(r.endedAt)}</span>
          <span class="pill small${r.live ? " livePill" : ""}">${esc(reasonLabel(r.reason))}</span>
          <span class="num runTotal">${fmtLong(timed)}</span>
          ${r.live ? "" : `<button type="button" data-del="${esc(r.id)}" class="delbtn" aria-label="Delete run from ${esc(dayFull(r.endedAt))}">Delete</button>`}
        </div>
        <div class="runBar" role="img" aria-label="Breakdown of this run">${r.splits.map((s) =>
          `<span class="runSeg" style="flex:${Math.max(1, s.elapsed)} 1 0" title="${esc(s.name)} · ${esc(fmtLong(s.elapsed))}"></span>`).join("")}
          ${r.offTrack ? `<span class="runSeg off" style="flex:${Math.max(1, r.offTrack)} 1 0" title="Off-Track · ${esc(fmtLong(r.offTrack))}"></span>` : ""}
        </div>
        <div class="muted small">${top.map((s) => `${esc(s.name)} ${fmtLong(s.elapsed)}`).join(" · ")}${r.splits.length > 4 ? ` · +${r.splits.length - 4} more` : ""}${r.offTrack ? ` · Off-Track ${fmtLong(r.offTrack)}` : ""}</div>
      </li>`;
    }).join("") + `</ul>`;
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
  const liveNote = M.cur.hasLive ? " · includes the run in progress" : "";
  const scr = $("#anStatLine");
  scr.textContent = M.A.previous
    ? `${pl(M.cur.runs.length, "run")} · compared with the ${M.v.compare ? "" : "(hidden) "}previous stretch${liveNote}`
    : `${pl(M.cur.runs.length, "run")}${liveNote}`;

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
  else if (view.anTab === "runs") body.innerHTML = runsHTML(M);
  else body.innerHTML = (firstVisit ? "" : kpiHTML(M) + insightsHTML(M)) + overviewHTML(M)
    + (firstVisit || M.v.taskKey ? "" : insightFootnote(M));

  wire(M);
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

/* ---------- event wiring (re-bound on every render, the body is replaced) ---------- */
function wire(M) {
  const body = $("#anBody");

  for (const b of body.querySelectorAll("[data-task]")) {
    const openTask = () => { view.anTaskKey = b.dataset.task; renderAnalytics(); };
    b.onclick = openTask;
    b.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openTask(); } };
  }
  // Bars open their task when they belong to one.
  for (const b of body.querySelectorAll("[data-key]")) {
    if (b.closest(".chart")) {
      // A bar names a task: on touch, show its numbers; the card's button opens the task.
      // (Mouse users already get the full tooltip on hover and can click straight through.)
      b.onclick = () => {
        if (!b.dataset.key || !lastModel) return;
        const e = lastModel.cur.tasks.find((x) => x.key === b.dataset.key);
        if (!e) return;
        if (touchFirst()) {
          pickState.key = e.key;
          const box = $("#anPick");
          if (box) { box.innerHTML = pickHTML(lastModel, e); box.classList.remove("empty"); }
          // Mark the chosen bar so the selection is visible on a touch screen.
          for (const bar of document.querySelectorAll(".chartBarsV .barRow, .chartBarsH .barRow")) {
            bar.classList.toggle("picked", bar === b);
          }
        } else {
          view.anTaskKey = b.dataset.key;
          renderAnalytics();
        }
      };
      b.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          if (b.dataset.key && lastModel && lastModel.cur.tasks.some((x) => x.key === b.dataset.key)) {
            e.preventDefault();
            view.anTaskKey = b.dataset.key;
            renderAnalytics();
          }
        }
      };
    }
  }

  const back = body.querySelector("#anBack");
  if (back) back.onclick = () => { view.anTaskKey = null; renderAnalytics(); };
  for (const id of ["#anForget", "#anForget2"]) {
    const b = body.querySelector(id);
    if (b) b.onclick = forgetSeries;
  }
  for (const b of body.querySelectorAll("[data-open]")) {
    b.onclick = () => { view.anTaskKey = b.dataset.open; renderAnalytics(); };
  }
  for (const b of body.querySelectorAll("[data-drill]")) {
    b.onclick = () => { view.anDrill[view.anTaskKey] = b.dataset.drill; renderAnalytics(); };
  }
  for (const b of body.querySelectorAll("[data-del]")) {
    b.onclick = async () => {
      if (!(await ask("Delete this run from history?", "Delete"))) return;
      deleteRun(b.dataset.del);
      renderAnalytics();
    };
  }
  for (const b of body.querySelectorAll("[data-orient]")) {
    b.onclick = () => { saveViewPrefs({ anOrient: b.dataset.orient }); renderAnalytics(); };
  }
  for (const b of body.querySelectorAll("[data-mode]")) {
    b.onclick = () => { view.anNumMode = b.dataset.mode === "numbers"; renderAnalytics(); };
  }
  for (const b of body.querySelectorAll("[data-act='widen']")) {
    b.onclick = () => { setTimeframe("all"); };
  }
  for (const b of body.querySelectorAll("[data-act='clearSearch']")) {
    b.onclick = () => { setSearch(""); };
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

/* Search re-renders the body only: the input must not lose focus while typing. */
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
  // Re-rendering replaces the element the tooltip describes (bars are re-drawn on every render).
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

/* The runs the current timeframe covers (and the open task, if any). */
function exportRuns(M) {
  let data = runsInRange(M.all, M.A.ranges.current, M.A.nowMs);
  if (M.v.taskKey) data = data.filter((r) => r.splits.some((s) => s.name === M.v.taskKey));
  return data;
}

function doExport() {
  const M = lastModel || model();
  const format = $("#anFormat").value;
  const spec = EXPORT_FORMATS.find((f) => f.id === format) || EXPORT_FORMATS[0];
  const scope = $("#anScope").value;
  const data = exportRuns(M);
  if (!data.length) { toast("Nothing in this timeframe to export.", { type: "error" }); return; }
  try {
    const text = buildExport(format, scope, data, groupByTask(data), {
      title: M.v.taskKey ? `Timer analytics — ${M.v.taskKey}` : `Timer analytics — ${M.A.label}`,
    });
    const stamp = toISO(Date.now());
    downloadText(text, `timer-analytics-${stamp}.${spec.ext}`, spec.mime);
    toast(`Exported ${spec.label} (${pl(data.length, "run")}).`, { type: "success" });
  } catch (err) {
    toast("Export failed: " + err.message, { type: "error" });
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
    toast("Summary copied.", { type: "success" });
  } catch {
    // Clipboard is permission-gated on some browsers; a prompt is the honest fallback.
    try { window.prompt("Copy the summary:", text); } catch {}
  }
}

/* ---------- destructive: forget one task's history ---------- */
async function forgetSeries() {
  const M = lastModel || model();
  const e = M.cur.tasks.find((x) => x.key === M.v.taskKey);
  if (!e) return;
  const ids = new Set(e.runs.filter((r) => !r.live).map((r) => r.runId));
  // A stored run can hold other tasks too. Only delete whole runs when every split belongs to this task.
  const whole = [...ids].filter((id) => {
    const run = M.all.find((r) => r.id === id);
    return run && run.splits.every((s) => s.name === e.key || (s.elapsed === 0 && !s.done));
  });
  const partial = ids.size - whole.length;
  const msg = partial
    ? `"${e.name}" shares ${pl(partial, "run")} with other tasks, which cannot be removed from history without deleting them too. Delete history for the ${pl(whole.length, "run")} that are only "${e.name}"?`
    : `Delete every history entry for "${e.name}"?`;
  if (!(await ask(msg, "Delete"))) return;
  for (const id of whole) deleteRun(id);
  view.anTaskKey = null;
  renderAnalytics();
  toast(whole.length ? `Deleted ${pl(whole.length, "run")}.` : "Nothing was deleted.", { type: whole.length ? "success" : "info" });
}

/* ---------- init ---------- */
let helpOpen = false;

export function initAnalytics() {
  // The toolbar button. Without this the dialog has no way to open from the UI.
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
    if (prefs.anTimeframe === "custom") { renderAnalytics(); }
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
    t.onclick = () => { view.anTab = t.dataset.tab; view.anTaskKey = null; renderAnalytics(); };
  });
  // Arrow keys move between tabs (roving tabindex).
  document.querySelector('.anTabs').addEventListener("keydown", (e) => {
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
    renderAnalytics();
    toast("History cleared.", { type: "success" });
  };

  $("#anClose").onclick = () => $("#analyticsDlg").close();
  $("#anHelp").onclick = () => { helpOpen = true; $("#anHelpDlg").showModal(); };
  $("#anHelpClose").onclick = $("#anHelpOk").onclick = () => { helpOpen = false; $("#anHelpDlg").close(); };
  $("#anHelpDlg").addEventListener("close", () => {
    helpOpen = false;
    // Return focus to the button that opened it, not to the page behind two dialogs.
    if ($("#analyticsDlg").open) $("#anHelp").focus();
  });

  $("#anBody").addEventListener("keydown", onBodyKey);
  $("#analyticsDlg").addEventListener("keydown", onDlgKey);

  initTip();
  // Refresh while open so a running timer's history entry stays current.
  onRunsChange(() => { if ($("#analyticsDlg").open) renderAnalytics(); });
  $("#analyticsDlg").addEventListener("close", () => { view.anTipKey = null; });
}

/* Dialog-level keys: 1-4 switch sections, / focuses the task search, ? opens the legend. */
function onDlgKey(e) {
  if (helpOpen) return;
  const dlg = $("#analyticsDlg");
  if (!dlg.open) return;
  const typing = e.target.closest && e.target.closest("input, textarea, select");
  if (!typing) {
    const idx = { "1": "tasks", "2": "trend", "3": "tags", "4": "runs" }[e.key];
    if (idx) {
      e.preventDefault();
      view.anTab = idx; view.anTaskKey = null; renderAnalytics();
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
}

/* Enter/Space on a focused chart bar opens its task; Escape inside the body goes back. */
function onBodyKey(e) {
  if (e.key === "Escape" && view.anTaskKey) { e.preventDefault(); view.anTaskKey = null; renderAnalytics(); return; }
  const bar = e.target.closest && e.target.closest("[data-key]");
  if (bar && (e.key === "Enter" || e.key === " ")) {
    const isTask = bar.classList.contains("barRow") || bar.closest(".anList") || bar.classList.contains("legendItem");
    if (isTask && bar.dataset.key && lastModel && lastModel.cur.tasks.some((t) => t.key === bar.dataset.key)) {
      e.preventDefault();
      view.anTaskKey = bar.dataset.key;
      renderAnalytics();
    }
  }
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
