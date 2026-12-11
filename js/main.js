// Entry point: wires the modules together and starts the app.
import { subscribe } from "./core/state.js";
import { setRenderer } from "./core/view.js";
import { render, updateTimes, timesKey } from "./ui/render.js";
import { initTicker, startTicker } from "./core/ticker.js";
import { showPendingToast } from "./ui/toast.js";
import { applyPrefs, initPrefs } from "./features/prefs.js";
import { initTasks } from "./features/tasks.js";
import { initBulk } from "./features/bulk.js";
import { initTagEditor } from "./features/tags.js";
import { initListBar } from "./features/listbar.js";
import { initIO } from "./features/io.js";
import { initPopout, updatePopUI } from "./features/popout.js";
import { initSettings } from "./features/settings.js";
import { initSync, schedulePush } from "./features/sync.js";
import { onKey } from "./features/keys.js";
import { initRuns } from "./core/runs.js";
import { loadAliases } from "./core/aliases.js";
import { initLibrary } from "./features/library.js";
import { initAnalytics } from "./features/analytics.js";
import { initInspector } from "./features/inspector.js";

// History, aliases and library must be loaded before anything renders or captures.
initRuns();
loadAliases();
initPrefs();

setRenderer(render);
subscribe(render);        // redraw after every save
subscribe(schedulePush);  // push to the cloud after every save (if signed in)

initTasks();
initBulk();
initTagEditor();
initListBar();
initIO();
initLibrary();
initAnalytics();
initPopout();
initSettings();
initInspector();
document.addEventListener("keydown", onKey);
// While the pop-out holds #app, this document must not answer Space / Enter as well: one press
// would then start and pause the timer in the same instant.
document.addEventListener("timerorganizer:popout", () => document.removeEventListener("keydown", onKey));
document.addEventListener("timerorganizer:unpop", () => document.addEventListener("keydown", onKey));

applyPrefs();
render();
updatePopUI();
/*
 * The clock used to be a plain setInterval(updateTimes, 100). It now goes through core/ticker.js,
 * which pauses while the page is hidden and redraws nothing when the numbers did not change: a
 * page that was frozen overnight comes back to a clean frame instead of a stale one.
 */
initTicker({ draw: updateTimes, keys: timesKey });
startTicker();
initSync();
showPendingToast();

// initPrefs() already stamped <html data-dev="on|off">: CSS uses it to keep dev affordances
// out of a normal visit entirely.

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
