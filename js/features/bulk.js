// Multi-select mode: clicking rows toggles them; the bar applies one action to all of them.
import { $ } from "../core/dom.js";
import { state } from "../core/state.js";
import { view, bulkSel, refresh } from "../core/view.js";
import { askEst } from "../ui/dialogs.js";
import { visibleTasks } from "./listbar.js";
import { applyBulk } from "../core/bulkops.js";

export function setBulk(on) {
  view.bulk = on;
  view.lastClickedId = null;
  bulkSel.clear();
  refresh();
}

/* Click a row. Shift-click selects the whole range between the last click and this one,
   using the list exactly as shown (so the current filter still bounds the range). */
export function toggleBulkId(id, { shiftKey = false } = {}) {
  const vis = visibleTasks().map((t) => t.id);
  if (shiftKey && view.lastClickedId && vis.includes(view.lastClickedId) && vis.includes(id)) {
    const a = vis.indexOf(view.lastClickedId), b = vis.indexOf(id);
    const [lo, hi] = a < b ? [a, b] : [b, a];
    for (let i = lo; i <= hi; i++) bulkSel.add(vis[i]);
  } else if (bulkSel.has(id)) {
    bulkSel.delete(id);
  } else {
    bulkSel.add(id);
  }
  view.lastClickedId = id;
  refresh();
}

/* One button: select every task the current filter shows, or clear if they all are. */
function toggleSelectAll() {
  const vis = visibleTasks();
  const all = vis.length > 0 && vis.every((t) => bulkSel.has(t.id));
  if (all) bulkSel.clear();
  else vis.forEach((t) => bulkSel.add(t.id));
  refresh();
}

async function run(act) {
  const ids = new Set(bulkSel);
  if (!ids.size) return;
  if (act === "del") {
    // Imported lazily: tasks.js imports toggleBulkId from here, so a static import would cycle.
    // The question comes first (the same save-to-library offer a single row's Delete gets), and
    // a cancelled answer leaves the selection alone so nothing picked is lost.
    const { confirmTaskDelete, deleteTasks } = await import("./tasks.js");
    if (!(await confirmTaskDelete([...ids].map((id) => state.tasks.find((t) => t.id === id))))) return;
    deleteTasks([...ids]);
    bulkSel.clear();
    refresh();
    return;
  }
  if (act === "est") {
    const minutes = await askEst();
    if (minutes == null) return;
    applyBulk(ids, "est", { minutes });
  } else {
    applyBulk(ids, act);
  }
  refresh();
}

/* The "counts towards the plan / logged in history" toggles from the multi-select bar. */
export async function bulkSetActive(active) {
  applyBulk(bulkSel, "active", { active });
  refresh();
}
export async function bulkSetLog(logHistory) {
  applyBulk(bulkSel, "log", { logHistory });
  refresh();
}

export function initBulk() {
  $("#bulkBtn").onclick = () => setBulk(!view.bulk);
  $("#bulkAll").onclick = toggleSelectAll;
  $("#bulkDone").onclick = () => run("done");
  $("#bulkOpen").onclick = () => run("open");
  $("#bulkReset").onclick = () => run("reset");
  $("#bulkEst").onclick = () => run("est");
  $("#bulkDel").onclick = () => run("del");
  const a = $("#bulkCountAct"), l = $("#bulkLog"), s = $("#bulkSave");
  if (a) a.onclick = () => bulkSetActive(false);
  if (l) l.onclick = () => bulkSetLog(false);
  if (s) s.onclick = () => promptSaveSelection();
}

/* Save exactly what is selected to the library (the "small catalogue" flow). */
async function promptSaveSelection() {
  const { promptSaveCurrentSet } = await import("./library.js");
  await promptSaveCurrentSet();
  refresh();
}
