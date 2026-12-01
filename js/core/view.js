// UI-only state (not saved, not synced): bulk-select mode, search text, filters, dialogs.
export const view = {
  bulk: false,
  search: "",
  status: "all",        // "all" | "open" | "done"
  matchAll: false,      // tag filter: false = any selected tag, true = all selected tags
  filtersOpen: false,
  tagKeys: new Set(),   // selected tag keys (see tagKey in tagdata.js)
  lastClickedId: null,  // anchor for shift-click range selection in bulk mode
  libQuery: "",         // library dialog search box
  libTarget: null,      // entry id pending a "name this set" prompt
  anTab: "tasks",       // analytics tab: "tasks" (overview + task page) | "trend" (runs + run page) | "tags"
  anTaskKey: null,      // open task page (its groupKey); null = the overview
  anRunId: null,        // open run page (a run id); null = the run list
  anDrill: {},          // taskKey -> last drill-down chart ("time" | "pace" | "compare")
  anNumMode: false,     // per-task panel as a ranked list instead of a chart
  anTipKey: null,       // breakdown currently expanded under a chart (touch-friendly tap target)
  anMerging: false,     // the "merge tasks" bar is open and its checkboxes replace the charts
  anMergeSel: new Set(),// task keys ticked in that bar
  // Library sets are folders: which ones are open, and which set the standalone "set" dialog shows.
  // Kept on `window` so a hot reload of library.js does not silently lose it (view state is not
  // saved anyway, but a module reload must not leave the two halves disagreeing).
  libOpen: (window.__timerLibOpen ||= new Set()),
  setViewId: null,
  sendTaskId: null,     // the live task the "add to a set" dialog is about
  dragTaskId: null,     // live drag: which task row is being dragged
};

export const bulkSel = new Set();

// render() is registered from main.js so modules can ask for a redraw without importing it.
let renderFn = () => {};
export function setRenderer(fn) { renderFn = fn; }
export function refresh() { renderFn(); }

export function resetBulk() {
  view.bulk = false;
  view.lastClickedId = null;
  bulkSel.clear();
}
