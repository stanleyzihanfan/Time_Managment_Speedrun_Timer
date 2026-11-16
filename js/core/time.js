import { state } from "./state.js";
import { now } from "./util.js";

export function fmt(ms, dec) {
  ms = Math.max(0, ms);
  const tenths = Math.floor(ms / 100) % 10;
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  let out = h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  if (dec) out += "." + tenths;
  return out;
}

export function fmtDiff(ms, dec) {
  return (ms > 0 ? "+" : "-") + fmt(Math.abs(ms), dec);
}

/* Elapsed time on a task, including the segment that is currently running. */
export function live(t) {
  const running = state.running && state.selectedId === t.id;
  return t.elapsed + (running ? now() - state.segStart : 0);
}

export function liveOff() {
  return state.offTrack + (state.running && !state.selectedId ? now() - state.segStart : 0);
}

/* Time left on one task. Inactive ("don't count") tasks have no bearing on the plan. */
export const remainingOf = (t) => (t.done || !t.active ? 0 : Math.max(0, t.est - live(t)));

/* Sum of remaining time over every task (hidden-by-filter tasks included).
   Inactive tasks are skipped: that is what "does not count towards the final time" means. */
export function remainingTotal() {
  let sum = 0;
  for (const t of state.tasks) sum += remainingOf(t);
  return sum;
}

export const totalTime = () => state.totalAccum + (state.running ? now() - state.segStart : 0);

/* "1:05:00" / "25:00" / "0:00" - a compact duration for labels and exports. */
export function fmtLong(ms) {
  ms = Math.max(0, Math.round(ms / 1000) * 1000);
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}
