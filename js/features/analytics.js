// Analytics dialog: per-task stats across appearances, run history, and export.
import { $ } from "../core/dom.js";
import { state } from "../core/state.js";
import { view, refresh } from "../core/view.js";
import { EXPORT_FORMATS, EXPORT_SCOPES } from "../core/constants.js";
import { fmtLong } from "../core/time.js";
import { allRuns, seriesByTask, deleteRun, clearRuns, onRunsChange, store as runStore } from "../core/runs.js";
import { reasonLabel } from "../core/reasons.js";
import { buildExport } from "./exporter.js";
import { ask } from "../ui/dialogs.js";
import { toast } from "../ui/toast.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x) => Math.round(x * 100) + "%";
const day = (ms) => (ms ? new Date(ms).toLocaleDateString() : "—");

/* Visible runs: the stored history plus the run in progress, shaped the same way. */
function runs() { return allRuns(); }
function series() { return seriesByTask(runs()); }

/* ---------- overview ---------- */
function overviewHTML(list, ser) {
  const total = ser.reduce((s, e) => s + e.total, 0);
  const off = list.reduce((s, r) => s + (r.offTrack || 0), 0);
  const tracked = total + off;
  const days = new Set(list.filter((r) => r.endedAt).map((r) => new Date(r.endedAt).toDateString()));
  const inbox = state.tasks.filter((t) => t.logHistory === false).length;
  const excluded = state.tasks.filter((t) => t.active === false).length;

  const card = (label, value, sub) =>
    `<div class="card"><span class="label">${label}</span><span class="cardVal">${value}</span>${sub ? `<span class="sub">${sub}</span>` : ""}</div>`;

  // With no timed time at all, a percentage is meaningless - say so instead of printing 100%.
  const offValue = tracked > 0 ? pct(off / tracked) : "—";
  const offSub = tracked > 0 ? fmtLong(off) : "nothing tracked yet";

  // Explain an empty task list instead of just showing zeros.
  const notes = [];
  if (!ser.length && list.length) {
    const emptyRuns = list.filter((r) => !r.splits.length).length;
    if (emptyRuns === list.length) {
      notes.push(`All ${list.length} recorded run${list.length === 1 ? " was" : "s were"} spent off-track, or on tasks that opt out of history, so there is nothing per task yet.`);
    }
  }
  if (excluded) notes.push(`${excluded} task${excluded === 1 ? "" : "s"} ${excluded === 1 ? "doesn't" : "don't"} count towards the plan.`);
  if (inbox) notes.push(`${inbox} task${inbox === 1 ? " is" : "s are"} excluded from history.`);

  return `<div class="cards">
    ${card("Tasks tracked", ser.length, `${list.length} run${list.length === 1 ? "" : "s"}`)}
    ${card("Total time", fmtLong(total), "across all tasks")}
    ${card("Off-track", offValue, offSub)}
    ${card("Active days", days.size, "days with history")}
  </div>
  ${notes.map((n) => `<p class="muted small">${n}</p>`).join("")}`;
}

/* ---------- task list ---------- */
function taskListHTML(ser) {
  if (!ser.length) {
    return `<p class="muted">No history yet. Every reset, library load or Task &gt; save folds the current run into history, so a few runs is all it takes.</p>`;
  }
  const max = Math.max(1, ...ser.map((e) => e.total));
  return `<ul class="anList">` + ser.map((e) => {
    const width = Math.round((e.total / max) * 100);
    const trend = e.trend === 1 ? '<span class="behind">▲ slower</span>' : e.trend === -1 ? '<span class="ahead">▼ faster</span>' : "";
    return `<li class="anRow" data-key="${esc(e.key)}" tabindex="0">
      <span class="anName">${esc(e.name)}</span>
      <span class="anMeta muted">${e.count} run${e.count === 1 ? "" : "s"} · last ${day(e.last && e.last.at)}${trend ? " · " + trend : ""}</span>
      <span class="anBar"><span style="width:${width}%"></span></span>
      <span class="anTotal num">${fmtLong(e.total)}</span>
    </li>`;
  }).join("") + `</ul>`;
}

/* ---------- task detail ---------- */
function sparkline(points) {
  if (points.length < 2) return "";
  const w = 260, h = 56, pad = 4;
  const max = Math.max(...points), min = Math.min(...points);
  const span = max - min || 1;
  const xs = points.map((_, i) => pad + (i * (w - pad * 2)) / (points.length - 1));
  const ys = points.map((p) => h - pad - ((p - min) / span) * (h - pad * 2));
  const d = xs.map((x, i) => `${i ? "L" : "M"}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(" ");
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Time per run"><path d="${d}"/></svg>`;
}

function detailHTML(ser) {
  const e = ser.find((x) => x.key === view.anTaskKey);
  if (!e) return "";
  const rows = [
    ["Runs", e.count],
    ["Total", fmtLong(e.total)],
    ["Average", fmtLong(e.mean)],
    ["Median", fmtLong(e.median)],
    ["Best", fmtLong(e.best)],
    ["Worst", fmtLong(e.worst)],
    ["Estimate", fmtLong(e.est)],
    ["Avg vs estimate", (e.diff > 0 ? "+" : "-") + fmtLong(Math.abs(e.diff))],
    ["Finished", `${e.done} of ${e.count}`],
    ["Last run", day(e.last && e.last.at)],
  ];
  return `<section class="detail">
    <div class="detailHead"><h3>${esc(e.name)}</h3><button type="button" id="anBack">Back to all tasks</button></div>
    ${sparkline(e.runs.map((r) => r.elapsed))}
    <div class="statGrid">${rows.map(([k, v]) => `<div><span class="label">${k}</span><span class="num">${esc(v)}</span></div>`).join("")}</div>
    <ul class="runLines">${e.runs.slice(-12).reverse().map((r) =>
      `<li><span class="muted">${day(r.at)} · ${esc(reasonLabel(r.reason))}</span><span class="num">${fmtLong(r.elapsed)}</span>` +
      `<span class="${r.elapsed > r.est ? "behind" : "ahead"}">${(r.elapsed - r.est > 0 ? "+" : "-") + fmtLong(Math.abs(r.elapsed - r.est))}</span></li>`
    ).join("")}</ul>
    <details><summary>Rename / merge</summary>
      <p class="muted small">Renaming a task in the task editor rewrites old history so the series follows it.</p>
      <div class="row"><button type="button" id="anForget" class="danger">Delete this task's history</button></div>
    </details>
  </section>`;
}

/* ---------- runs list ---------- */
function runsHTML(list) {
  if (!list.length) return `<p class="muted">Nothing recorded yet.</p>`;
  return `<ul class="runList">` + list.slice().reverse().map((r) => `
    <li>
      <div class="runTop">
        <span>${day(r.endedAt)}</span>
        <span class="muted">${esc(reasonLabel(r.reason))}</span>
        <span class="num">${fmtLong(r.total)}</span>
        ${r.live ? '<span class="pill small">in progress</span>' : `<button type="button" data-del="${esc(r.id)}" class="delbtn" aria-label="Delete run">Delete</button>`}
      </div>
      <div class="muted small">${r.splits.length} split${r.splits.length === 1 ? "" : "s"}${r.offTrack ? ` · off-track ${fmtLong(r.offTrack)}` : ""}</div>
    </li>`).join("") + `</ul>`;
}

/* ---------- render ---------- */
export function renderAnalytics() {
  const list = runs();
  const ser = series();
  $("#anBody").innerHTML =
    overviewHTML(list, ser) +
    (view.anTab === "tasks"
      ? (view.anTaskKey ? detailHTML(ser) : taskListHTML(ser))
      : runsHTML(list));
  for (const b of document.querySelectorAll("#anBody [data-key]")) {
    b.onclick = () => { view.anTaskKey = b.dataset.key; renderAnalytics(); };
  }
  const back = $("#anBack");
  if (back) back.onclick = () => { view.anTaskKey = null; renderAnalytics(); };
  const forget = $("#anForget");
  if (forget) forget.onclick = () => forgetSeries();
  for (const b of document.querySelectorAll("#anBody [data-del]")) {
    b.onclick = async () => {
      if (!(await ask("Delete this run from history?", "Delete"))) return;
      deleteRun(b.dataset.del);
      renderAnalytics();
    };
  }
  for (const t of document.querySelectorAll(".anTab")) {
    const on = t.dataset.tab === view.anTab;
    t.classList.toggle("on", on);
    t.setAttribute("aria-selected", String(on));
  }
}

async function forgetSeries() {
  const e = series().find((x) => x.key === view.anTaskKey);
  if (!e) return;
  if (!(await ask(`Delete every history entry for "${e.name}"?`, "Delete"))) return;
  const ids = new Set(e.runs.map((r) => r.runId).filter((id) => id !== "__live__"));
  for (const id of ids) deleteRun(id);
  view.anTaskKey = null;
  renderAnalytics();
  toast("History deleted for that task.", { type: "success" });
}

/* ---------- export ---------- */
function downloadText(text, filename, mime) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function doExport() {
  const format = $("#anFormat").value;
  const scope = $("#anScope").value;
  const spec = EXPORT_FORMATS.find((f) => f.id === format) || EXPORT_FORMATS[0];
  let data = runs();
  // When a task is open, "this task" exports just that series' runs.
  if (view.anTaskKey) {
    const e = series().find((x) => x.key === view.anTaskKey);
    if (e) {
      const ids = new Set(e.runs.map((r) => r.runId));
      data = data.filter((r) => ids.has(r.id));
    }
  }
  const ser = seriesByTask(data);
  try {
    const text = buildExport(format, scope, data, ser, { title: view.anTaskKey && ser[0] ? `Timer analytics — ${ser[0].name}` : "Timer analytics" });
    downloadText(text, `timer-analytics-${new Date().toISOString().slice(0, 10)}.${spec.ext}`, spec.mime);
    toast(`Exported ${spec.label}.`, { type: "success" });
  } catch (err) {
    toast("Export failed: " + err.message, { type: "error" });
  }
}

/* ---------- init ---------- */
export function initAnalytics() {
  for (const sel of ["#anFormat", "#anScope"]) {
    const el = $(sel);
    const spec = sel === "#anFormat" ? EXPORT_FORMATS : EXPORT_SCOPES;
    el.innerHTML = spec.map((s) => `<option value="${s.id}">${s.label}</option>`).join("");
  }
  $("#analyticsBtn").onclick = openAnalytics;
  $("#anExport").onclick = doExport;
  $("#anClear").onclick = async () => {
    if (!(await ask("Delete all run history? This can't be undone (analytics only; your tasks stay).", "Delete all"))) return;
    clearRuns();
    view.anTaskKey = null;
    renderAnalytics();
    toast("History cleared.", { type: "success" });
  };
  document.querySelectorAll(".anTab").forEach((t) => {
    t.onclick = () => { view.anTab = t.dataset.tab; view.anTaskKey = null; renderAnalytics(); };
  });
  $("#anClose").onclick = () => $("#analyticsDlg").close();
  onRunsChange(() => { if ($("#analyticsDlg").open) renderAnalytics(); });
}

export function openAnalytics() {
  renderAnalytics();
  $("#analyticsDlg").showModal();
}
