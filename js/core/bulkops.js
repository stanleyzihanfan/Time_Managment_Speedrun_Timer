// Bulk actions on a set of task ids. Shared by the multi-select bar and other callers
// (library save, "don't count" toggling) so the semantics can only be defined once.
import { state, mutate } from "./state.js";
import { snapshotRun, renameInHistory } from "./runs.js";
import { SAVE_REASONS } from "./reasons.js";

/*
 * act:
 *   done | open | reset | del   - as before
 *   est     - needs `minutes`
 *   active  - needs `active` (true = counts towards the plan, false = excluded)
 *   log     - needs `logHistory` (false = never contributes to history/analytics)
 */
export function applyBulk(ids, act, opts = {}) {
  const set = ids instanceof Set ? ids : new Set(ids);
  if (!set.size) return null;
  if (act === "del") snapshotRun(SAVE_REASONS.delete);
  mutate(() => {
    const ts = state.tasks.filter((t) => set.has(t.id));
    if (act === "del") {
      state.tasks = state.tasks.filter((t) => !set.has(t.id));
      if (set.has(state.selectedId)) state.selectedId = null;
    } else if (act === "done") {
      ts.forEach((t) => { t.done = true; });
      if (set.has(state.selectedId)) state.selectedId = null;
    } else if (act === "open") {
      ts.forEach((t) => { t.done = false; });
    } else if (act === "reset") {
      ts.forEach((t) => { t.elapsed = 0; });
    } else if (act === "est") {
      ts.forEach((t) => { t.est = Math.max(0, Number(opts.minutes) || 0) * 60000; });
    } else if (act === "active") {
      ts.forEach((t) => { t.active = !!opts.active; });
    } else if (act === "log") {
      ts.forEach((t) => { t.logHistory = !!opts.logHistory; });
    }
  });
  return set.size;
}

/* Rename a task, keeping its history series with it (rename == same identity, new spelling). */
export function renameTaskWithHistory(task, newName, doMutate) {
  const old = task.name;
  doMutate(() => { task.name = newName; });
  return renameInHistory(old, newName);
}
