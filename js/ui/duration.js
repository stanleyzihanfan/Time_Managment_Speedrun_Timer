// Time input parsing shared by the dev inspector and the dialogs that edit durations in JS.
// Accepts "25m" / "25 min" / "1.5m" (minutes), "m:ss" and "h:mm:ss".

export function parseDuration(input, kind) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  // "25m" or a bare number: minutes
  const mins = raw.match(/^([\d.]+)\s*m(in)?$/i);
  if (mins) return Math.round(parseFloat(mins[1]) * 60000);
  const parts = raw.split(":").map((p) => p.trim());
  if (parts.length === 2) {
    const m = Number(parts[0]), s = Number(parts[1]);
    if (!Number.isFinite(m) || !Number.isFinite(s)) return null;
    return Math.round((m * 60 + s) * 1000);
  }
  if (parts.length === 3) {
    const h = Number(parts[0]), m = Number(parts[1]), s = Number(parts[2]);
    if (![h, m, s].every(Number.isFinite)) return null;
    return Math.round((h * 3600 + m * 60 + s) * 1000);
  }
  return null;
}

/* "12:34" / "1:02:03" for editing - the same shape parseDuration accepts back. */
export function toDurationInput(ms) {
  ms = Math.max(0, Math.round(ms / 1000) * 1000);
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}
