# Plan: Run Library, Analytics, Dev Mode, Sync overhaul

Agreed decisions (locked):

- **A — Excluded tasks (A1).** `task.active` (default `true`). Inactive tasks drop out of the
  "Expected end" / remaining-sum math. They keep tracking time and stay visible (dimmed).
- **B — Duplicate names.** One normalizer `nameKey()` (trim, collapse whitespace, casefold) is used
  for the duplicate guardrail, library merge and analytics grouping. Renaming is allowed but must
  stay unique. Library load merges into an existing task by `nameKey` instead of duplicating.
- **C — History retention.** `historyCap` is a global max-entries cap over run history.
  `0` and `-1` mean *forever*. Retired entries are pruned oldest-first, on write **and** on load.
  Each task has `logHistory` (default `true`); tasks with `logHistory === false` never contribute
  to history entries and never appear in analytics.
- **D — Dev mode.** Per-device, gated behind `?dev=1` (or long-press on the version line).
  Click-to-edit on values in the UI (hover shows the affordance). The task being timed cannot have
  its elapsed time edited (estimate edits are fine).
- **E — Bulk select.** One multi-select toggle; clicking rows selects. One Select all / Select
  none button respecting the active filter. Action bar is kept.
- **Sync.** Item-level docs + tombstones. Sync-off disables reads *and* writes (listener torn down).
  Force-sync button reports pushed/pulled/merged counts.
- **Renames.** Renaming a task rewrites its history entries with the new name (series stays with
  the task).
- **Reset run** offers to save the current set to the library first.
- **F — Library sets are folders.** A library entry *is* a set and behaves like a folder: it
  expands in place to list its members, and each member can be put on the timer on its own.
  A set may be empty and carries its own tags (same editor as a task). A task is in **one** set
  at a time: sending, moving, dragging and **Exchange with…** are all transfers, never copies.
  Membership is by `nameKey`; a set also keeps the member's `id` when it knows it, so a row can
  name its set without a lookup by name.
- **G — Merging a task into another (analytics).** Points move to the target. When a run holds
  both (one point per task per run), the two become one **averaged** point: elapsed averaged,
  estimate averaged, `done` OR'd, tags unioned, and the run's own total is left alone. Source
  names are recorded as aliases so they pool into the target from then on. The whole change is a
  single undo (`snapshotHistory` / `restoreHistory`).
- **H — Moving single points (dev mode).** A recorded point can be moved to another task or split
  out into a new task of its own. A split-out point leaves its run (the run may disappear if it
  held nothing else) and lands in a new run dated like the original. Moving into a task that
  already has a point in that run goes through the same averaging as G, after a confirmation.

## Storage / sync shape

```
localStorage
  timerOrganizer.v1          live state (schema 2)
  timerOrganizer.library.v1  { entries: [...], tombstones: {...} }
  timerOrganizer.runs.v1     { runs: [...], tombstones: {...} }
  timerOrganizer.firebase    sync config
  timerOrganizer.prefs       per-device prefs (theme, sort, devMode, syncEnabled, historyCap cache)

Firestore (users/{uid}/)
  data/timer                 live state
  library/{entryId}          one saved set (its members, tags, template flag) + tombstones
  runs/{runId}               run history + tombstones
  meta/settings              historyCap
```

## Modules

New: `core/names.js`, `core/library.js`, `core/runs.js`, `core/synclog.js`,
`features/library.js`, `features/analytics.js`, `features/exporter.js`, `features/inspector.js`.

## Build order

1. schema v2 + `names.js` + `active` / `logHistory` + prefs
2. sync redesign
3. library
4. run capture + cap
5. analytics + exporter
6. dev-mode inspector
7. bulk redesign, active UI, rename rewrite, save-before-reset
8. sw.js bump, README, verification
9. library as folders (F): set tags, empty sets, member rows, send/move/exchange, drag & drop
10. merge tasks (G) and single-point moves (H), both undoable
