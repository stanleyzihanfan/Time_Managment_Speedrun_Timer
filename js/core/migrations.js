// One-time upgrades of the saved data, run once when the app starts.
//
// History used to be exactly one thing: a run (a stretch of tracking). Saving a single point on
// its own ("Reset time" -> Keep this time) added a second kind of entry to the same store, and
// every entry now says which kind it is. Old entries say nothing, and everything that reads the
// store treats "no kind" as a run already - so nothing could be misread. This pass makes that
// explicit instead of leaving it to every reader, refuses an old entry that could not be a run,
// and stamps the stored schema version. It only ever rewrites the history key, atomically, and
// only once: a second launch reads the version and moves on.
import { RUNS_KEY } from "./constants.js";
import { cleanRun, STORED } from "./runs.js";

const read = () => {
  try { return JSON.parse(localStorage.getItem(RUNS_KEY)); } catch { return null; }
};

/* Returns { from, to, runs } for the report, or null when there was nothing to do. */
export function migrateRuns(raw = read()) {
  if (!raw || !Array.isArray(raw.runs)) return null;
  const from = Number(raw.schema) || 1;
  if (from >= STORED) return null;

  const out = [];
  for (const r of raw.runs) {
    if (!r || typeof r !== "object") continue;
    // Old entries are runs. An old entry with no splits cannot be a run (a run is only stored
    // when it holds something), and turning it into a point would invent a task - drop it, the
    // same way the store drops anything that is not its shape.
    if (!Array.isArray(r.splits) || !r.splits.length) continue;
    const clean = cleanRun(r);
    if (!clean.kind) clean.kind = "run";
    out.push(clean);
  }
  out.sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));

  const next = { schema: STORED, runs: out, tombstones: raw.tombstones || {} };
  try {
    localStorage.setItem(RUNS_KEY, JSON.stringify(next));
  } catch (e) {
    // Out of space: leave the old data untouched. The readers already treat "no kind" as a run,
    // so the app still works and the upgrade can be tried again on the next launch.
    console.warn("Could not upgrade the saved history", e);
    return { from, to: from, runs: 0, failed: true };
  }
  return { from, to: STORED, runs: out.length };
}

/* Run every data upgrade. Called from main.js before any store is loaded. */
export function runMigrations() {
  const runs = migrateRuns();
  if (runs && !runs.failed && runs.to !== runs.from) {
    console.info(`History upgraded to schema ${runs.to}: ${runs.runs} stored record(s) kept.`);
  }
  return { runs };
}
