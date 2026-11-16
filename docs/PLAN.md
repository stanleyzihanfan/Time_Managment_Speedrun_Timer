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
  library/{entryId}          library entries + tombstones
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
