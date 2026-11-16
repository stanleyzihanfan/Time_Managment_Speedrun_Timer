# Time_Managment_Speedrun_Timer
Speedrun timer-esque progressive web app to help with time managment.
Go to https://stanleyzihanfan.github.io/Time_Managment_Speedrun_Timer/

## Features beyond the timer

- **Library** - save the current run (or just the multi-selected tasks) as a reusable set, then
  load it back later: replace the run, append to it, or only fill in the missing tasks.
  A saved set stores a *blueprint* (name, estimate, tags), never live per-run facts, and loading
  merges by task name so time you already tracked is never lost.
- **Analytics** - every reset / library load / delete folds the run into history. Tasks are grouped
  by name, so doing the same task across many runs builds one series (runs, total, mean, median,
  best, worst, estimate accuracy, trend). Export as CSV, JSON, Markdown or an HTML report.
- **Per-task flags** - "Don't count" removes a task from the Expected-end plan;
  "No history" keeps it out of analytics entirely.
- **Dev mode** - open with `?dev=1`, then click any value in the UI to edit it in place.
  The task currently being timed is locked for time edits (its estimate stays editable).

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
  features.css          Library, analytics, badges, dev-mode affordances
  responsive.css        Small-window / pop-out tweaks

js/
  main.js               Entry point: wires everything together
  core/
    constants.js        Storage keys, tag colors, sort options, export formats, schema version
    state.js            Saved data + save()/mutate()/commit(), task shape (cleanTask)
    time.js             Time formatting, live elapsed/remaining, the plan total
    tagdata.js          Tag helpers (identity, cleaning)
    names.js            nameKey() - the one name normalizer (dupes, merge, analytics grouping)
    library.js          Saved-set store, hydrate/restore, import/export
    runs.js             Run history store, capture (snapshotRun), cap, series aggregation
    bulkops.js          Bulk action semantics shared by the bar and other callers
    reasons.js          Why a run was recorded
    synclog.js          Sync activity log
    view.js             UI-only state: bulk mode, search text, filters
    dom.js, util.js     Small helpers
  features/
    tasks.js            Start/pause, select, finish, add/edit/delete, reset
    tags.js             Tag chips + tag editor in the task dialog
    listbar.js          Search, filter, sort (matchesFilter is the single filter predicate)
    bulk.js             Multi-select mode
    library.js          Library dialog + save/restore flows
    analytics.js        Analytics dialog
    exporter.js         CSV / JSON / Markdown / HTML builders (pure, no DOM)
    inspector.js        Dev mode: click-to-edit bindings + raw JSON editor
    prefs.js            Theme, sort, dev mode, sync switch, history cap (per device)
    popout.js           Always-on-top pop-out window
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

## Data and sync

Everything saves to `localStorage` first; the cloud is optional and per device.

```
timerOrganizer.v1            live tasks + timer      (schema 2)
timerOrganizer.library.v1    saved sets + tombstones
timerOrganizer.runs.v1       run history + tombstones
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

## Dev mode

Open the app with `?dev=1`. Then:

- click a value (estimate, elapsed time, total, expected end, ...) to edit it in place;
  `Enter` saves, `Escape` cancels, and inputs accept `m:ss`, `h:mm:ss` or `30m`
- the task that is currently being timed cannot have its time edited (its estimate can)
- Settings -> Developer -> **Open raw data editor** edits tasks, library and history as one
  JSON object; it is validated through the normal sanitizer, so bad input changes nothing
- the pencil next to a task name edits the name (the row itself still selects the task)

## Running locally
The app uses ES modules, so open it through a local server rather than double-clicking index.html:

    python3 -m http.server 8000

then visit http://localhost:8000.
