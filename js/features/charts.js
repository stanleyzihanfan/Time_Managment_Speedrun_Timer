// SVG chart builders for analytics. Pure functions returning HTML strings - no DOM, no state,
// no dependencies. Every chart carries the numbers it draws in data-* attributes so the dialog
// can show a hover tooltip, and a tappable (not hover-only) breakdown for touch users.
//
// Common options:
//   height   px height for band/area charts (default 210)
//   title    accessible name (rendered in <title>)
//   fmt      (valueMs) => label for the numbers drawn
//   ticks    number of y ticks (time charts label them via fmtAxis: minutes, or seconds on short scales)
import { esc } from "../core/util.js";
import { fmtLong } from "../core/time.js";
import { fmtAxis } from "../core/stats.js";

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const r1 = (n) => Math.round(n * 10) / 10;

/* "Nice" tick values covering [0, max]: 1/2/5 x 10^n steps, so ticks read 0, 50, 100 -
   and, because the ladder is taken in milliseconds, also 33s / 1:06 instead of 33.3 min. */
export function niceTicks(max, count = 4) {
  if (!(max > 0)) return [0];
  // Two ladders: 1-2-5 over seconds (0:15, 0:30) and over minutes (0:05, 0:10, 0:20).
  // Using both keeps ticks human - a millisecond ladder would produce 1:05:28 style ticks.
  const cand = [];
  for (const base of [1000, 60000]) {
    const r = max / count / base;
    const mag = Math.pow(10, Math.floor(Math.log10(r)));
    const norm = r / mag;
    const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag * base;
    if (step >= 1000) cand.push(step);
  }
  // Enough ticks to read the scale, but never so many they crowd: aim for `count`, allow count+1.
  const step = cand.filter((x) => Math.ceil(max / x) <= count + 1).sort((a, b) => a - b)[0] || Math.max(...cand);
  const top = Math.ceil(max / step - 1e-9) * step;
  const out = [];
  for (let v = 0; v <= top + step / 2; v += step) out.push(Math.round(v));
  return out;
}

function emptyChart(msg, height) {
  return `<div class="chartEmpty" style="min-height:${height}px"><span>${esc(msg)}</span></div>`;
}

/* Trim an axis label list down to what fits the width. */
function thinLabels(labels, width, perLabel) {
  const max = Math.max(2, Math.floor(width / perLabel));
  if (labels.length <= max) return labels;
  const step = Math.ceil(labels.length / max);
  return labels.map((l, i) => (i % step === 0 || i === labels.length - 1 ? l : ""));
}

const fmtDef = (ms) => fmtLong(ms);
/* Time ticks: label them in minutes normally, in seconds when the whole scale is short. */
function timeTicks(ticks) {
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : 0;
  return { ticks, short: step > 0 && step <= 5 * 60_000 };
}
const yGrid = (ticks, short, x0, x1, yOf) =>
  ticks.map((v) => {
    const y = r1(yOf(v));
    return `<line x1="${x0}" x2="${x1}" y1="${y}" y2="${y}" class="grid"/>` +
      `<text x="${x0 - 8}" y="${y}" class="axis" text-anchor="end" dominant-baseline="middle">${esc(fmtAxis(v, short))}</text>`;
  }).join("");
const CHART_MARGIN_LEFT = 40; // room for y tick labels

/* ---------- bars (used for the per-task chart and the estimate comparison) ---------- */
/*
 * items: [{ key, label, sub, value, value2?, cls?, tip? }]
 * Vertical: labels under the bars. Horizontal: one row per item, name on the left.
 * `value2` draws a second, thinner bar on the same scale (estimate next to actual).
 */
export function barsChart({ items, height = 210, axis = "", fmt = fmtDef, orientation = "v", title = "", format = null }) {
  if (!items.length) return emptyChart("No tasks match this view.", height);
  if (format) fmt = format;
  const max = Math.max(...items.map((i) => Math.max(i.value || 0, i.value2 || 0)), 0);
  const { ticks, short } = timeTicks(niceTicks(max));
  const top = ticks[ticks.length - 1] || 1;

  const tip = (i) => esc(i.tip || `${i.label}: ${fmt(i.value)}`);

  if (orientation === "h") {
    const rowH = 34;
    const H = items.length * rowH + 26; // + x axis labels
    // Name column sized to the longest label (12px font, ~6.6px per char), between 84 and 200px.
    const nameW = Math.round(clamp(Math.max(...items.map((i) => i.label.length)) * 6.2, 84, 220));
    const L = 40 + nameW;              // y tick labels + name column
    const R = 12;
    const W = 640 + Math.max(0, nameW - 112); // viewBox grows with the name column
    const plotW = W - L - R;
    const body = items.map((i, idx) => {
      const y = idx * rowH + 4;
      const bh = i.value2 ? 11 : 14;
      const w = top > 0 ? Math.max(1, (i.value / top) * plotW) : 0;
      const w2 = i.value2 ? Math.max(1, (i.value2 / top) * plotW) : 0;
      return `<g class="barRow ${i.cls || ""}" data-tip="${tip(i)}" data-key="${esc(i.key || "")}" tabindex="0" role="button" aria-label="${tip(i)}">` +
        `<rect x="${L}" y="${y}" width="${r1(plotW)}" height="${rowH - 8}" class="barHit"/>` +
        `<text x="${L - 8}" y="${y + (rowH - 8) / 2}" class="barLabel" text-anchor="end" dominant-baseline="middle">${esc(i.label)}</text>` +
        (i.value2 ? `<rect class="bar alt" x="${L}" y="${y + 2}" width="${r1(w2)}" height="10" rx="3"/>` : "") +
        `<rect class="bar ${i.cls || ""}" x="${L}" y="${i.value2 ? y + 15 : y + 3}" width="${r1(w)}" height="${bh}" rx="3"/>` +
        `</g>`;
    }).join("");
    const xTicks = ticks.map((v) => {
      const x = L + (v / top) * plotW;
      return `<text x="${r1(x)}" y="${items.length * rowH + 12}" class="axis" text-anchor="middle">${esc(fmtAxis(v, short))}</text>`;
    }).join("");
    const gridLines = ticks.map((v) => {
      const x = L + (v / top) * plotW;
      return `<line x1="${r1(x)}" x2="${r1(x)}" y1="0" y2="${items.length * rowH}" class="grid"/>`;
    }).join("");
    return `<div class="chart chartBarsH"><svg viewBox="0 0 ${W} ${H}" class="chartSvg" role="img" aria-label="${esc(title || axis)}">` +
      `<title>${esc(title || axis)}</title>${gridLines}${body}${xTicks}` +
      `<line x1="${L}" x2="${L}" y1="0" y2="${items.length * rowH}" class="axisLine"/></svg></div>`;
  }

  // Vertical: thin bars, rotated labels only when they would not fit.
  const bandH = height - 26;         // plot height
  const L = CHART_MARGIN_LEFT, R = 8, W = 640;
  const n = items.length;
  const band = (W - L - R) / n;
  const barW = clamp(band * (items.some((i) => i.value2) ? 0.42 : 0.62), 3, 46);
  const yOf = (v) => bandH - (v / top) * (bandH - 6);
  const labels = items.map((i) => i.label);
  const showLabels = thinned(labels, W - L - R, n);
  const body = items.map((i, idx) => {
    const cx = L + band * idx + band / 2;
    const h = Math.max(i.value > 0 ? 2 : 0, ((i.value / top) * (bandH - 6)));
    const h2 = i.value2 ? Math.max(1, ((i.value2 / top) * (bandH - 6))) : 0;
    const x = cx - (items.some((z) => z.value2) ? barW : barW / 2);
    const label = showLabels[idx];
    return `<g class="barRow ${i.cls || ""}" data-tip="${tip(i)}" data-key="${esc(i.key || "")}" tabindex="0" role="button" aria-label="${tip(i)}">` +
      `<rect x="${r1(L + band * idx)}" y="0" width="${r1(band)}" height="${bandH}" class="barHit"/>` +
      (i.value2 ? `<rect class="bar alt" x="${r1(x - barW - 2)}" y="${r1(yOf(i.value2))}" width="${r1(Math.max(3, barW))}" height="${r1(Math.max(2, h2))}" rx="3"/>` : "") +
      `<rect class="bar ${i.cls || ""}" x="${r1(x)}" y="${r1(yOf(i.value))}" width="${r1(barW)}" height="${r1(h)}" rx="3"/>` +
      (label ? `<text x="${r1(cx)}" y="${bandH + 16}" class="barLabel" text-anchor="middle">${esc(label)}</text>` : "") +
      `</g>`;
  }).join("");
  return `<div class="chart chartBarsV"><svg viewBox="0 0 ${W} ${height}" class="chartSvg" role="img" aria-label="${esc(title || axis)}">` +
    `<title>${esc(title || axis)}</title>` +
    yGrid(ticks, short, L, W - R, yOf) + body +
    `<line x1="${L}" x2="${W - R}" y1="${bandH}" y2="${bandH}" class="axisLine"/></svg>` +
    `<div class="chartScroller" role="group" aria-label="Bars">` +
    items.map((i) => `<button type="button" class="barChip" data-tip="${tip(i)}" data-key="${esc(i.key || "")}">${esc(i.label)}</button>`).join("") +
    `</div></div>`;
}

/* Vertical bars keep every label when they fit; otherwise show every nth. */
function thinned(labels, width, n) {
  if (!width) return labels;
  const per = Math.max(28, Math.min(64, width / Math.max(1, n)));
  const fits = labels.filter((l) => l.length * 6.2 <= per);
  if (fits.length === labels.length) return labels;
  const step = Math.ceil(labels.length / Math.max(2, Math.floor(width / 64)));
  return labels.map((l, i) => (i % step === 0 ? l : ""));
}

/* ---------- line / area: time over days, per-run history ---------- */
/*
 * points: [{ x: label, tip, value, value2?, xTip? }]
 * value2 draws a dashed reference line (the estimate).
 * Markers are added only when they won't crowd the line.
 */
export function lineChart({ points, height = 210, fmt = fmtDef, title = "", area = true, ticks: tickCount = 4, axis = "Time (minutes)" }) {
  if (!points.length) return emptyChart("Nothing to plot in this range.", height);
  if (points.length === 1) {
    // A single point is not a trend: show a bar so the number is still visible.
    return barsChart({ items: [{ key: "", label: points[0].x, value: points[0].value, tip: points[0].tip }], height, fmt, title });
  }
  const W = 640, L = CHART_MARGIN_LEFT, R = 14, H = height;
  const plotH = H - 26;
  const maxRaw = Math.max(...points.map((p) => Math.max(p.value || 0, p.value2 || 0)), 0);
  const { ticks, short } = timeTicks(niceTicks(maxRaw, tickCount));
  const top = ticks[ticks.length - 1] || 1;
  const xOf = (i) => L + (i * (W - L - R)) / (points.length - 1);
  const yOf = (v) => plotH - (clamp(v, 0, top) / top) * (plotH - 6);

  const line = points.map((p, i) => `${i ? "L" : "M"}${r1(xOf(i))},${r1(yOf(p.value))}`).join(" ");
  const base = plotH;
  const fill = `${line} L${r1(xOf(points.length - 1))},${base} L${r1(xOf(0))},${base} Z`;
  const ref = points.some((p) => p.value2)
    ? `<path class="ref" d="${points.map((p, i) => `${i ? "L" : "M"}${r1(xOf(i))},${r1(yOf(p.value2))}`).join(" ")}"/>`
    : "";
  const showDots = points.length <= 28;
  const dots = points.map((p, i) =>
    `<circle class="dot" cx="${r1(xOf(i))}" cy="${r1(yOf(p.value))}" r="${showDots ? 3.2 : 0}"/>` +
    // Generous invisible hit target: 14px around each point, works for mouse and touch.
    `<circle class="hit" cx="${r1(xOf(i))}" cy="${r1(yOf(p.value))}" r="10" tabindex="0" role="img" data-tip="${esc(p.tip)}" aria-label="${esc(p.tip)}"/>`
  ).join("");
  const labels = thinned(points.map((p) => p.x), W - L - R, points.length);
  const xLabels = points.map((p, i) => labels[i] ? `<text x="${r1(xOf(i))}" y="${plotH + 16}" class="barLabel" text-anchor="middle">${esc(labels[i])}</text>` : "").join("");

  return `<div class="chart chartLine"><svg viewBox="0 0 ${W} ${H}" class="chartSvg" role="img" aria-label="${esc(title || axis)}">` +
    `<title>${esc(title || axis)}</title>` +
    yGrid(ticks, short, L, W - R, yOf) +
    (area ? `<path class="fillArea" d="${fill}"/>` : "") +
    ref + `<path class="line" d="${line}"/>` + dots + xLabels +
    `<line x1="${L}" x2="${W - R}" y1="${plotH}" y2="${plotH}" class="axisLine"/></svg></div>`;
}

/* ---------- donut: where the time went by tag ---------- */
/*
 * slices: [{ key, label, value, color?, pct?, tip }]  - already ordered, biggest first.
 * The total sits in the hole; the legend is a real list so it is readable and tappable.
 */
export function donutChart({ slices, size = 168, fmt = fmtDef, title = "", centerLabel = "Tracked" }) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  if (!(total > 0)) return emptyChart("No tracked time in this range.", size);
  const R = 70, stroke = 22, C = 2 * Math.PI * R;
  let acc = 0;
  const arcs = slices.filter((s) => s.value > 0).map((s) => {
    const frac = s.value / total;
    const len = Math.max(0.5, frac * C - 2); // 2px gap between arcs
    const dash = `${r1(len)} ${r1(C - len)}`;
    const off = r1(-acc * C);
    acc += frac;
    return `<circle class="slice" cx="84" cy="84" r="${R}" fill="none" stroke="${esc(s.color || "var(--muted)")}" stroke-width="${stroke}" ` +
      `stroke-dasharray="${dash}" stroke-dashoffset="${off}" data-tip="${esc(s.tip)}" data-key="${esc(s.key)}" tabindex="0" role="img" aria-label="${esc(s.tip)}"/>`;
  }).join("");
  const legacy = slices.filter((s) => s.legacy).length;
  const legend = slices.map((s) =>
    `<li class="legendItem" data-tip="${esc(s.tip)}" data-key="${esc(s.key)}" tabindex="0">` +
    `<i class="dot" style="background:${esc(s.color || "var(--muted)")}"></i>` +
    `<span class="lgName">${esc(s.label)}</span>` +
    `<span class="lgPct">${Math.round((s.value / total) * 100)}%</span>` +
    `<span class="lgVal num">${esc(fmt(s.value))}</span></li>`
  ).join("");
  return `<div class="donutWrap">` +
    `<div class="donutBox"><svg viewBox="0 0 168 168" class="donutSvg" role="img" aria-label="${esc(title || "Time by tag")}">` +
    `<title>${esc(title || "Time by tag")}</title>` +
    `<circle cx="84" cy="84" r="${R}" fill="none" class="donutTrack" stroke-width="${stroke}"/>${arcs}</svg>` +
    `<div class="donutCenter"><span class="dcVal num">${esc(fmt(total))}</span><span class="dcLabel">${esc(centerLabel)}</span></div></div>` +
    `<ul class="legend">${legend}</ul>` +
    (legacy ? `<p class="muted small">${legacy} slice${legacy === 1 ? "" : "s"} have no label.</p>` : "") +
    `</div>`;
}

/* ---------- scored bar: one bar with the estimate marked ---------- */
/* A single value on a 0..max scale, with a caret at the reference value (the estimate). */
export function gaugeBar({ value, ref, max, fmt = fmtDef, label = "", cls = "" }) {
  const top = Math.max(max || 0, value || 0, ref || 0, 1);
  const pctV = clamp((value / top) * 100, 0, 100);
  const pctR = clamp((ref / top) * 100, 0, 100);
  const over = ref > 0 && value > ref;
  return `<div class="gauge ${cls}" role="img" aria-label="${esc(`${label}: ${fmt(value)} of ${fmt(ref)}`)}">` +
    `<span class="gaugeTrack"><span class="gaugeFill ${over ? "over" : "under"}" style="width:${r1(pctV)}%"></span>` +
    (ref > 0 ? `<span class="gaugeRef" style="left:${r1(pctR)}%" title="Estimate ${esc(fmt(ref))}"></span>` : "") + `</span>` +
    `<span class="gaugeVal num">${esc(fmt(value))}</span></div>`;
}

/* ---------- sparkline (KPI tiles) ---------- */
/* values in ms; `ref` (optional) draws a quiet dashed line at the estimate. */
export function sparkline({ values, width = 120, height = 32, ref }) {
  if (!values || values.length < 2) return "";
  const max = Math.max(...values, ref || 0, 1);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const xOf = (i) => 1 + (i * (width - 2)) / (values.length - 1);
  const yOf = (v) => height - 2 - ((v - min) / span) * (height - 4);
  const d = values.map((v, i) => `${i ? "L" : "M"}${r1(xOf(i))},${r1(yOf(v))}`).join(" ");
  const refLine = ref ? `<line x1="1" x2="${width - 1}" y1="${r1(yOf(ref))}" y2="${r1(yOf(ref))}" class="sparkRef"/>` : "";
  const area = `${d} L${r1(xOf(values.length - 1))},${height} L1,${height} Z`;
  return `<svg class="spark" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" preserveAspectRatio="none" aria-hidden="true" focusable="false">` +
    `<path class="sparkArea" d="${area}"/>${refLine}<path class="sparkLine" d="${d}"/>` +
    `<circle class="sparkDot" cx="${r1(xOf(values.length - 1))}" cy="${r1(yOf(values[values.length - 1]))}" r="2.6"/></svg>`;
}

/* ---------- small labelled progress (e.g. "12 of 18 finished") ---------- */
export function progressBar({ done, total, label = "" }) {
  const pct = total > 0 ? clamp((done / total) * 100, 0, 100) : 0;
  return `<div class="progress" role="img" aria-label="${esc(`${label} ${done} of ${total}`)}">` +
    `<span class="progressFill" style="width:${r1(pct)}%"></span></div>`;
}
