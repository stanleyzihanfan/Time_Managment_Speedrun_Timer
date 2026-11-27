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
  anTab: "tasks",       // analytics tab: "tasks" | "trend" | "tags" | "runs"
  anTaskKey: null,      // selected task series in analytics
  anDrill: {},          // taskKey -> last drill-down chart ("time" | "pace" | "compare")
  anNumMode: false,     // per-task panel as a ranked list instead of a chart
  anTipKey: null,       // breakdown currently expanded under a chart (touch-friendly tap target)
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
