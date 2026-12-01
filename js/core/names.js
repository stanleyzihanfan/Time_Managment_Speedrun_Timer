// One normalizer for task names, shared by three features so they can never disagree:
//   - the duplicate-name guardrail (two tasks may not share a nameKey)
//   - merging a library entry into the live list on load
//   - grouping runs per task in analytics
// Renaming a task rewrites its history, so "same identity == same nameKey" holds end to end.
export const nameKey = (name) => String(name || "").trim().replace(/\s+/g, " ").toLowerCase();

/* First free name among `taken` (nameKeys or names): "Walk" -> "Walk (2)" -> "Walk (3)". */
export function uniqueName(name, taken, max = 80) {
  const base = String(name || "Task").trim().slice(0, max) || "Task";
  const used = taken instanceof Set ? taken : new Set([...taken].map(nameKey));
  if (!used.has(nameKey(base))) return base;
  for (let i = 2; i < 1000; i++) {
    const suffix = ` (${i})`;
    const cand = base.slice(0, max - suffix.length) + suffix;
    if (!used.has(nameKey(cand))) return cand;
  }
  return base.slice(0, max - 8) + " " + Date.now().toString(36).slice(-6);
}

/* true if `name` is already used by a live task other than `exceptId`. */
export function nameTaken(tasks, name, exceptId = null) {
  const k = nameKey(name);
  return tasks.some((t) => t.id !== exceptId && nameKey(t.name) === k);
}

/*
 * Variants of a name that nothing uses yet: "Walk" taken -> "Walk 2" -> "Walk 3".
 * Used when a point is moved to a task name that does not exist (the claimer gave it a title).
 */
export function freeName(name, taken, max = 80) {
  const base = String(name || "Task").trim().slice(0, max) || "Task";
  const used = taken instanceof Set ? taken : new Set([...taken].map(nameKey));
  if (!used.has(nameKey(base))) return base;
  for (let i = 2; i < 1000; i++) {
    const cand = `${base} ${i}`;
    if (cand.length <= max && !used.has(nameKey(cand))) return cand;
  }
  return base.slice(0, max - 8) + " " + Date.now().toString(36).slice(-6);
}
