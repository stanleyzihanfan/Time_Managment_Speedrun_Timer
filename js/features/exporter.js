// Pure exporters: turn analytics data into text. No DOM, no downloads - see downloadText.
import { fmtLong } from "../core/time.js";
import { reasonLabel } from "../core/reasons.js";

/* ---------- shared shaping ---------- */

/* Flatten a run into rows, one per split. Skips empty splits. */
export function runRows(runs) {
  const rows = [];
  for (const r of runs) {
    for (const s of r.splits) {
      rows.push({
        endedAt: r.endedAt,
        date: r.endedAt ? new Date(r.endedAt) : null,
        runReason: reasonLabel(r.reason),
        task: s.name,
        estimate: s.est,
        elapsed: s.elapsed,
        diff: s.elapsed - s.est,
        done: s.done,
      });
    }
  }
  return rows;
}

/* A summary row per task series. */
export function summaryRows(series) {
  return series.map((e) => ({
    task: e.name,
    runs: e.count,
    total: e.total,
    mean: e.mean,
    median: e.median,
    best: e.best,
    worst: e.worst,
    estimate: e.est,
    diff: e.diff,
    finished: e.done,
    lastAt: e.last ? e.last.at : 0,
    trend: e.trend,
  }));
}

/* ---------- CSV ---------- */
function cell(v) {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString();
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCSV(headers, rows) {
  const out = [headers.map((h) => cell(h.label)).join(",")];
  for (const r of rows) out.push(headers.map((h) => cell(h.get(r))).join(","));
  return out.join("\r\n") + "\r\n";
}

const msToMin = (ms) => (Math.round((ms / 60000) * 100) / 100).toFixed(2);

const SPLIT_HEADERS = [
  { key: "date", label: "When", get: (r) => r.date },
  { key: "run", label: "Run reason", get: (r) => r.runReason },
  { key: "task", label: "Task", get: (r) => r.task },
  { key: "est_min", label: "Estimate (min)", get: (r) => msToMin(r.estimate) },
  { key: "elapsed_min", label: "Elapsed (min)", get: (r) => msToMin(r.elapsed) },
  { key: "diff_min", label: "Difference (min)", get: (r) => msToMin(r.diff) },
  { key: "done", label: "Finished", get: (r) => (r.done ? "yes" : "no") },
];

const SUMMARY_HEADERS = [
  { key: "task", label: "Task", get: (r) => r.task },
  { key: "runs", label: "Runs", get: (r) => r.runs },
  { key: "total_min", label: "Total (min)", get: (r) => msToMin(r.total) },
  { key: "mean_min", label: "Average (min)", get: (r) => msToMin(r.mean) },
  { key: "median_min", label: "Median (min)", get: (r) => msToMin(r.median) },
  { key: "best_min", label: "Best (min)", get: (r) => msToMin(r.best) },
  { key: "worst_min", label: "Worst (min)", get: (r) => msToMin(r.worst) },
  { key: "est_min", label: "Estimate (min)", get: (r) => msToMin(r.estimate) },
  { key: "diff_min", label: "Avg vs estimate (min)", get: (r) => msToMin(r.diff) },
  { key: "finished", label: "Finished runs", get: (r) => r.finished },
  { key: "last", label: "Last run", get: (r) => (r.lastAt ? new Date(r.lastAt) : "") },
];

export function csvFor(scope, runs, series) {
  const parts = [];
  if (scope !== "runs") parts.push(toCSV(SUMMARY_HEADERS, summaryRows(series)));
  if (scope !== "summary") {
    if (parts.length) parts.push("");
    parts.push(toCSV(SPLIT_HEADERS, runRows(runs)));
  }
  return parts.join("\r\n");
}

/* ---------- JSON ---------- */
export function jsonFor(scope, runs, series) {
  const data = {
    app: "timer-organizer-analytics",
    version: 1,
    exportedAt: new Date().toISOString(),
    scope,
  };
  if (scope !== "runs") data.tasks = summaryRows(series).map((r) => ({ ...r, lastAt: r.lastAt ? new Date(r.lastAt).toISOString() : null }));
  if (scope !== "summary") {
    data.runs = runs.map((r) => ({
      id: r.id,
      endedAt: r.endedAt ? new Date(r.endedAt).toISOString() : null,
      reason: reasonLabel(r.reason),
      total: r.total,
      offTrack: r.offTrack,
      splits: r.splits.map((s) => ({ task: s.name, est: s.est, elapsed: s.elapsed, done: s.done })),
    }));
  }
  return JSON.stringify(data, null, 2);
}

/* ---------- Markdown ---------- */
const mdCell = (s) => String(s).replace(/\|/g, "\\|");
const mdTable = (headers, rows) =>
  [
    `| ${headers.map((h) => h.label).join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${headers.map((h) => mdCell(h.get(r))).join(" | ")} |`),
  ].join("\n");

export function mdFor(scope, runs, series) {
  const out = [`# Timer analytics`, ``, `Exported ${new Date().toLocaleString()}`, ``];
  if (scope !== "runs") {
    out.push(`## Per task`, ``, mdTable(SUMMARY_HEADERS, summaryRows(series)), ``);
  }
  if (scope !== "summary") {
    out.push(`## Raw splits`, ``, mdTable(SPLIT_HEADERS, runRows(runs)), ``);
  }
  return out.join("\n");
}

/* ---------- HTML report ---------- */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function bar(value, max, cls = "") {
  const pct = max > 0 ? Math.max(1, Math.round((value / max) * 100)) : 0;
  return `<div class="track"><div class="fill ${cls}" style="width:${pct}%"></div></div>`;
}

export function htmlFor(scope, runs, series, { title = "Timer analytics" } = {}) {
  const rows = summaryRows(series);
  const maxTotal = Math.max(1, ...rows.map((r) => r.total));
  const maxEst = Math.max(1, ...rows.map((r) => r.estimate));
  const splitRows = runRows(runs);

  const table = (headers, data) =>
    `<table><thead><tr>${headers.map((h) => `<th>${esc(h.label)}</th>`).join("")}</tr></thead><tbody>` +
    data.map((r) => `<tr>${headers.map((h) => `<td>${esc(h.get(r))}</td>`).join("")}</tr>`).join("") +
    `</tbody></table>`;

  const bars = rows.map((r) =>
    `<div class="bar"><span class="nm">${esc(r.task)}</span>${bar(r.total, maxTotal)}<span class="val">${esc(fmtLong(r.total))}</span></div>`
  ).join("");

  const estBars = rows.map((r) =>
    `<div class="bar"><span class="nm">${esc(r.task)}</span>` +
    `<div class="dual"><div class="track"><div class="fill" style="width:${Math.round((r.estimate / maxEst) * 100)}%"></div></div>` +
    `<div class="track"><div class="fill alt" style="width:${Math.round((r.mean / maxEst) * 100)}%"></div></div></div>` +
    `<span class="val">${esc(fmtLong(r.estimate))} / ${esc(fmtLong(r.mean))}</span></div>`
  ).join("");

  const styles = `
  :root{color-scheme:light dark}
  body{font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;margin:0;padding:32px;max-width:980px;margin:auto;background:#f3f5f9;color:#1b2233}
  @media (prefers-color-scheme:dark){body{background:#1c2331;color:#e9edf5}}
  h1{font-size:24px;margin:0 0 4px}h2{font-size:18px;margin:32px 0 12px}
  .meta{opacity:.7;font-size:13px;margin-bottom:24px}
  table{border-collapse:collapse;width:100%;font-size:14px;margin-top:8px}
  th,td{border-bottom:1px solid rgba(128,128,128,.3);padding:8px;text-align:left}
  th{font-weight:600;opacity:.75;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
  td:nth-child(n+2){text-align:right;font-variant-numeric:tabular-nums}
  .bar{display:grid;grid-template-columns:180px 1fr 90px;gap:12px;align-items:center;margin:6px 0}
  .bar .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .bar .val{text-align:right;font-variant-numeric:tabular-nums;font-size:13px;opacity:.85}
  .track{background:rgba(128,128,128,.22);border-radius:4px;height:12px;overflow:hidden}
  .fill{height:100%;background:#12974f;border-radius:4px}
  .fill.alt{background:#1f7ae0}
  .dual .track{margin:2px 0}
  .dual{display:flex;flex-direction:column;justify-content:center}
  @media print{body{padding:0}.bar{break-inside:avoid}}
  `;

  const summaryBlock = scope !== "runs"
    ? `<h2>Total time per task</h2>${bars}<h2>Estimate vs average</h2>
       <p class="meta">Green = estimate, blue = average actual.</p>${estBars}
       <h2>Details</h2>${table(SUMMARY_HEADERS, rows)}`
    : "";

  const rawBlock = scope !== "summary"
    ? `<h2>Raw splits (${splitRows.length})</h2>${table(SPLIT_HEADERS, splitRows)}`
    : "";

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${styles}</style></head>
<body>
<h1>${esc(title)}</h1>
<div class="meta">Exported ${esc(new Date().toLocaleString())} · ${runs.length} run${runs.length === 1 ? "" : "s"} · ${rows.length} task${rows.length === 1 ? "" : "s"}</div>
${summaryBlock}${rawBlock}
</body></html>`;
}

/* ---------- picker ---------- */
export function buildExport(format, scope, runs, series, opts) {
  if (format === "csv") return csvFor(scope, runs, series);
  if (format === "json") return jsonFor(scope, runs, series);
  if (format === "md") return mdFor(scope, runs, series);
  if (format === "html") return htmlFor(scope, runs, series, opts);
  throw new Error("Unknown export format: " + format);
}
