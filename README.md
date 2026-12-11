# Time_Managment_Speedrun_Timer
Speedrun timer-esque progressive web app to help with time managment.
Go to https://stanleyzihanfan.github.io/Time_Managment_Speedrun_Timer/

## Features beyond the timer

- **Library** - saved sets are *folders of tasks*. Each one expands in place to show its members,
  and every member can be added to the timer on its own (`＋`) or taken out again. Sets can be
  empty, have tags of their own (same editor as a task), be renamed, duplicated, pinned as a
  template or deleted - deleting asks first and can be undone from the toast.
  A saved set stores *blueprints* (name, estimate, tags), never live per-run facts, and loading
  merges by task name so time you already tracked is never lost; a set loads into the timer as a
  whole, or one task at a time.
  - **Moving tasks between sets** - a task lives in one set at a time. Send it from its row
    (book icon), move it from the set's own list, drag a row onto a folder (or a member onto
    another folder), or use **Exchange with…** to swap two tasks between the sets that hold them.
    A task in no set that is dropped onto a set simply joins it.
  - **Saving** - with no sets yet, one click of the book icon files the task in a set of its own;
    after that the book icon asks where it should go, and **＋ New set** asks for the set's name
    (the task's name is filled in, ready to accept or retype) rather than naming it silently.
- **Per-task controls** - each row carries two buttons: a book icon that puts the task into a set
  or changes the set it is in (gold, with the set's name under it, when the task is already
  filed), and a `…` menu holding Edit, Count in plan, Reset time, Reopen, Move to another set,
  Remove from its set, Exchange with and Delete. Long rows stay quiet instead of showing five
  buttons each.
- **Deleting a task offers to keep it** - a task that is not in a saved set yet is never deleted
  in passing: the question is *Save to library first / Delete without saving / Cancel* (the same
  shape as Reset run). Saving files the row in its own set (or the set you pick), or, when several
  rows are deleted at once from the multi-select bar, saves them together as one named set. Rows
  that are already in a set are simply refreshed there, so their set keeps the newest estimate and
  tags; when every row is already filed the plain yes/no is asked.
- **Analytics** - every reset / library load / delete folds the run into history. The dialog has a
  page per task and a page per run, and they link into each other:
  - **Tasks** - KPI tiles (tracked time with a daily sparkline, average vs estimate, tasks finished,
    Off-Track share), insight lines and a per-task chart. Open a task and you get every point ever
    recorded for it - across every run it appeared in, never the runs it skipped - with
    time-per-run / per-day pace / estimate-vs-actual charts, a stat grid and the points table.
  - **Runs** - tracked time per day and a time-of-day strip, then one card per run. Open a run for
    its own page: what that stretch was made of, its task-by-task breakdown, and a link from any
    task straight to that task's page.
  - **Tags** - where the time went, by tag.
  - **Merge tasks** - “⇄ Merge tasks” folds two or more tasks into one series: their points move
    to the target task, and where two of them met in the same run the two points are averaged
    instead of doubled. Renamed spellings are remembered as aliases, and the whole thing is one
    undo away (toast → Undo).
  - **Moving points (dev mode)** - with `?dev=1`, every recorded point has a ⇄ button that moves
    that single point to another task, or splits it out into a brand-new task of its own.

  Timeframe picker (All time / Today / 7 / 30 / 90 days / This month / Last month / This year /
  custom dates), "vs previous" comparison, tag filter, per-task search and sort, chart metric and
  orientation, chart/numbers view, and one-click export or "Copy summary". The last view is
  remembered per device. See [Analytics](#analytics) below.
- **Keeping a time (`Reset time`)** - resetting one task asks first: **Keep this time as a data
  point / Reset only / Cancel**. Keeping it stores that task's time in history on its own - dated
  when you kept it, with its tags, and optionally tied to the run it came from - so it shows up in
  Analytics even when no run was ever recorded. It is never added to its run's total, so nothing
  is counted twice, and Undo puts the time back and takes the point out again. A task that is not
  in a saved set is offered **Save to library first** on the way. See [Saved points](#saved-points).
- **Per-task flags** - "Don't count" removes a task from the Expected-end plan;
  "No history" keeps it out of analytics entirely.
- **Dev mode** - nothing about it exists in a normal visit. Open with `?dev=1` and click any value
  to edit it in place (tasks, recorded points and runs); the analytics pages also gain add, delete
  and move controls for individual points, and the raw data editor can rewrite the whole library. The task currently being timed is locked for time edits (its
  estimate stays editable).

## Where things live

```
index.html              Page markup (all dialogs live here too)
manifest.webmanifest    PWA manifest
sw.js                   Service worker (offline cache). Add new files to FILES and bump CACHE.
icon-192.png, icon-512.png

css/
  theme.css             Colors, fonts, tag colors (dark + light). Start here to restyle.
  base.css              Reset, buttons, form fields
  layout.css            Header clock, current split, controls, search bar, split list
  tags.css              Tag chips, color swatches, tag editor
  dialogs.css           Dialogs, sync status, toast notifications
  features.css          Library, badges, dev-mode affordances
  analytics.css         Analytics dialog: toolbar, KPI tiles, charts, legend, tooltip
  sets.css              Library as folders: set rows, expanded members, pickers, merge preview
  responsive.css        Small-window / pop-out tweaks

js/
  main.js               Entry point: wires everything together
  core/
    constants.js        Storage keys, tag colors, sort options, export formats, schema version
    state.js            Saved data + save()/mutate()/commit(), task shape (cleanTask)
    time.js             Time formatting, live elapsed/remaining, the plan total
    tagdata.js          Tag helpers (identity, cleaning)
    names.js            nameKey() - the one name normalizer (dupes, merge, analytics grouping)
    library.js          Saved-set store as folders: entry CRUD, members, move/exchange, hydrate
    runs.js             Run history store, capture (snapshotRun), addPoint, cap, single-point edits
    migrations.js       One-time upgrades of saved data (run history schema) at startup
    aliases.js          Rename memory: old spelling -> current name, so a rename never rewrites history
    stats.js            Analytics maths: timeframes, buckets, filtering, sorting, KPI accuracy
    bulkops.js          Bulk action semantics shared by the bar and other callers
    reasons.js          Why a run was recorded
    synclog.js          Sync activity log
    view.js             UI-only state: bulk mode, search text, filters
    ticker.js           The one repeating timer: pauses when hidden, redraws only on change
    dom.js, util.js     Small helpers
  ui/
    render.js           The task list
    dialogs.js          Promise-based dialogs: ask / choose / text / picker
    tagEditor.js        The tag editor as a component (task dialog, set dialog, inline)
    duration.js         "1h 30m" <-> input value
    toast.js            Toasts (they follow the open dialog so Undo stays clickable)
  features/
    tasks.js            Start/pause, select, finish, add/edit/delete, reset
    tags.js             Tag chips + tag editor in the task dialog
    listbar.js          Search, filter, sort (matchesFilter is the single filter predicate)
    bulk.js             Multi-select mode
    library.js          Library dialog (folders, drag & drop), set picker, save/restore flows
    analytics.js        Analytics dialog: what to show, and the wiring
    charts.js           SVG chart builders (bars, line/area, donut, sparkline) - pure, no DOM
    exporter.js         CSV / JSON / Markdown / HTML builders (pure, no DOM)
    inspector.js        Dev mode: click-to-edit bindings + raw JSON editor
    prefs.js            Theme, sort, dev mode, sync switch, history cap (per device)
    popout.js           Always-on-top pop-out window (waits for the window to be live, comes home on wake)
    settings.js         Settings dialog
    sync.js             Firestore sync: live doc + per-item library/history with tombstones
    io.js               Export / import JSON
    keys.js             Keyboard shortcuts
  ui/
    render.js           Draws the list and the live timers
    toast.js            Toast notifications
    dialogs.js          Confirm / choice / text-prompt / estimate dialogs

tools/
  check-imports.js      node tools/check-imports.js - missing + circular imports
  check-ids.js          node tools/check-ids.js - DOM ids used by JS but absent from index.html

docs/PLAN.md            The agreed spec for the library / analytics / sync / dev-mode work
```

## Analytics

All the maths lives in `core/stats.js`, all the drawing in `features/charts.js`, the store in
`core/runs.js`, and `features/analytics.js` only decides what to show. Charts are plain inline
SVG: crisp at any width, they print and screenshot cleanly, and there is no chart library to keep
in sync.

- **Timeframe**: a run counts towards a window when it *ends* inside it; the run in progress
  counts as "now". "vs previous" compares the window with the stretch before it of equal length.
- **KPIs** always describe the whole window, even when a tag filter is on, so a filter can
  never make the headline numbers look wrong.
- **Per-task chart**: bars are coloured by the estimate story (green under, gold over, grey no
  estimate). Hover for the full tooltip; on touch, tap a bar to fill the card below it.
- **Task page**: click a bar (or a row). It lists every point recorded for that task, each still
  tied to the run it came from - a run without the task is simply not part of the series.
  "Delete all data" removes the whole series after confirming; a single point can be removed from
  its table row. `Escape` or "← All tasks" goes back.
- **Run page**: a run's own page shows what that stretch was made of - its tasks, estimates,
  actuals and Off-Track - and "Delete run" removes it whole without dev mode. Deleting runs from
  the list works the same way.
- **One exception**: the newest recorded run is never auto-deleted when emptied, because its
  clock is what the "banked" total refers to and the next fold compares against it.
- **Deleting a point** removes its time from the run too: the run's total drops by exactly what
  was removed, so it reads as if that task had never been in it. A run left with no tasks is
  deleted outright, and a toast offers Undo, which recreates the run if it had to go. Both pages
  edit the same records, so a point deleted on a task page is gone from its run page and the
  other way round.
- **Renaming** a task keeps its earlier points in the same series without rewriting them: a
  recorded point still says what the task was called that day, and the series shows the old
  spellings it folded in.
- **Merging tasks** (“⇄ Merge tasks” on the analytics task list): pick the tasks and the one they
  fold into, read the preview (points moving, same-run pairs being averaged, the new series), then
  confirm. The target keeps its own name; the sources' points join it; two points from the same
  run become one, averaged point (estimates averaged, the run's time unchanged). The old names are
  remembered as aliases, so a source task still on the timer folds into the target, and one Undo
  restores everything.
- **Dev mode** (`?dev=1`) adds, on both pages: click-to-edit on any recorded value, a delete button
  per point, a ⇄ button per point that moves it to another task or splits it into a new task of
  its own (the point leaves its run; a split-out point gets a run to itself, dated like the
  original), "+ Add a point" on a task page, "add a task to this run" on a run page, and
  "+ New run" to create a run - backdated, with its own label. A run's date is click-to-edit as
  `YYYY-MM-DD HH:MM`, and re-dating keeps its duration. A run holds one point per task, so adding
  a name that is already there is refused rather than merged.
- **Keyboard**: `1`-`3` switch sections, `/` searches tasks, `?` opens the legend, `Esc` steps back.
- **Export** follows the timeframe; "Copy summary" puts a text summary on the clipboard.

History is only as granular as the folds: a snapshot closes a run at reset / library load /
delete, so a run doubles as the unit for "per run" numbers.

## Data and sync

Everything saves to `localStorage` first; the cloud is optional and per device.

```
timerOrganizer.v1            live tasks + timer      (schema 3)
timerOrganizer.library.v1    saved sets + tombstones
                             { entries: [{ id, name, isTemplate, tags, tasks: [{ id, name, est, tags }] }] }
                             a set's `tasks` are its members; each task name is in at most one set
timerOrganizer.runs.v1       run history + tombstones (every split carries its own id);
                             schema 2: each entry has a `kind` ("run" | "point")
timerOrganizer.aliases.v1    rename memory, so old spellings pool into the current name
timerOrganizer.prefs         per-device prefs (never synced)
timerOrganizer.firebase      Firebase config
```

Firestore layout, all under `users/{uid}/`:

```
data/timer      the live tasks + timer (one doc, last writer wins)
library/{id}    one saved set per doc
runs/{id}       one history entry per doc
meta/settings   { historyCap }
```

Saved sets and history are synced **per item** so two devices editing different sets never clobber
each other. Deletes are tombstones (`{ deletedAt }`), because "missing here" is indistinguishable
from "the other device has not pushed it yet". Setting **Sync on this device** off stops both
reads and writes; **Force sync now** runs one explicit two-way pass and reports the counts.

`historyCap` is a global cap on run entries; `0` and `-1` both mean keep forever.

## Saved points

History holds two kinds of record, told apart by `kind`:

```
{ id, kind: "run",   startedAt, endedAt, reason, total, offTrack, splits: [...] }
{ id, kind: "point", startedAt, endedAt, reason, total, runId?, splits: [one split] }
```

A **run** is a stretch of tracking, folded on reset / library load / delete. A **point** is one
task's time kept on its own by `Reset time` -> *Keep this time*. Points exist so a single task can
be kept without recording (or polluting) a whole run:

- a point carries its own datetime (`splits[0].at`), so it is read where it was kept even when two
  land in the same second;
- `runId` records the run it was taken from when there is one (`"__live__"` means the run that was
  in progress, whose id is filled in when that run is next folded). It is knowledge only - the run
  keeps its own totals, so the same task is never counted twice;
- Analytics treats a point as one point, not a run (run counts, "time per run", streaks and the
  day strip all read it by its own date); a task's points table shows it as *saved on its own*
  with a link to its own page and, when it has one, a note of the run it came from; a run's page
  lists the points saved out of it.

Old history (no `kind`) is upgraded once at startup by `core/migrations.js`: every entry becomes
an explicit run, an old entry with no splits is dropped (a run is only ever stored with something
in it), and the store is stamped `schema: 2`. The readers already treat "no kind" as a run, so
the upgrade can fail (full storage) without breaking anything and is retried next launch.

## Dev mode

Dev mode exists **only while the page was opened with `?dev=1`**. It is never remembered across
visits, and when it is off there is no trace of it in the UI at all: no Developer block in
Settings, no pencils, no click-to-edit targets, no add/delete controls in analytics.

Open the app with `?dev=1`. Then:

- click a value (estimate, elapsed time, total, expected end, ...) to edit it in place;
  `Enter` saves, `Escape` cancels, and inputs accept `m:ss`, `h:mm:ss` or `30m`
- the task that is currently being timed cannot have its time edited (its estimate can)
- analytics: click any recorded value on a task or run page to edit it; delete a single point,
  add a point to a task, add a task to a run, create a backdated run, or re-date an existing one
- Settings -> Developer -> **Open raw data editor** edits tasks, library, history and rename
  aliases as one JSON object; it is validated through the normal sanitizer, so bad input changes
  nothing
- the pencil next to a task name edits the name (the row itself still selects the task)

## Staying responsive

The clock is a plain `setInterval(updateTimes, 100)` (`core/ticker.js`), started once at startup
and never slowed, stopped or re-armed - the same rate the app has always used, so the tenths step
smoothly in the main window and in the pop-out alike, including while the main window is behind
other apps. Ticks are never held back for looking "late", and the tick does not stop when a
document reports itself hidden: the pop-out exists so the app can sit behind other windows, so a
clock that is only right while the main window is in front would be the wrong clock.

What makes ten ticks a second cheap is the draw, not the rate: `updateTimes()` writes only the
nodes whose text changed, so a paused timer costs zero writes and a running one costs a handful
of text updates per second.

The pop-out window waits until its document is complete before `#app` is moved into it, and moves
the app back to the main page when the window closes. If a relaunch ever leaves the main page
without the app, it says so instead of looking merely asleep.

### Where things live in the pop-out

Moving `#app` into another window moves *everything inside it*, so the two windows do not split
neatly along "the app" and "its dialogs":

| in the window that holds `#app` | always in the main page |
|---|---|
| the split list and controls, `#popBack` | `#popBtn`, `#popNote` (the "timer is in the pop-out" note), `#popStuck` |
| **every `<dialog>`** and their contents (`#taskDlgTitle`, `#taskName`, `#anBody`, ...) | |
| `#taskMenu`, `#toasts` | |

`$()` in `core/dom.js` therefore looks in the document holding `#app` first, then the main page,
then the document last typed in - never "the current `document`", which in the pop-out window is
that window's own and holds none of the dialogs. `#app` itself is skipped as a scope: while a
modal is open it is inert and `#app.querySelector` returns nothing. Anything that must find a
dialog or a shortcut's "is one open?" answer asks the document holding `#app` (see `ui/toast.js`
and `features/keys.js`).

The `…` row menu keeps no state that can go stale: every press starts from a known-closed menu, a
second press on the same button closes it, and outside presses, Escape and the window losing focus
all close it.

## Running locally
The app uses ES modules, so open it through a local server rather than double-clicking index.html:

    python3 -m http.server 8000

then visit http://localhost:8000.
