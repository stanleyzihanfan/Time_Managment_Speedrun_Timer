// Draws the split list and the live timers.
import { $ } from "../core/dom.js";
import { state, selTask } from "../core/state.js";
import { view, bulkSel } from "../core/view.js";
import { fmt, fmtDiff, live, liveOff, totalTime, remainingTotal } from "../core/time.js";
import { now, esc } from "../core/util.js";
import { nameKey } from "../core/names.js";
import { tagChip } from "../features/tags.js";
import { visibleTasks, renderListBar } from "../features/listbar.js";
import { markBind } from "../features/inspector.js";
import { devMode } from "../features/prefs.js";
import { taskInLibrary, setOfTask, TASK_DRAG_TYPE } from "../features/library.js";

let refs = {}; // id -> { diff, time, ... } elements, so the 100ms tick doesn't rebuild the list

const ICON_BOOK = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v18H6.5A1.5 1.5 0 0 1 5 19.5v-15Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M5 17.5h14" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>`;
const ICON_MORE = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><circle cx="5" cy="12" r="1.7" fill="currentColor"/><circle cx="12" cy="12" r="1.7" fill="currentColor"/><circle cx="19" cy="12" r="1.7" fill="currentColor"/></svg>`;

/* Full redraw. Call after anything that changes the list, selection, filters or buttons. */
/*
 * `libEntries` lets a caller supply the library as it stands right now. state.save() snapshots
 * every store *before* it notifies, so a repaint triggered by the library listener would read a
 * library that does not yet hold the task being saved - and draw its book button as "not saved".
 */
let lastLibEntries = null;

export function render({ libEntries = null } = {}) {
  // The library, not the pre-notify snapshot in state.save(), decides the book button.
  if (libEntries) lastLibEntries = libEntries;
  const vis = visibleTasks();
  const visIds = new Set(vis.map((t) => t.id));
  for (const id of [...bulkSel]) if (!visIds.has(id)) bulkSel.delete(id); // never act on hidden tasks
  renderListBar();

  const ul = $("#splits");
  refs = {};
  ul.innerHTML = "";
  for (const t of vis) {
    const checked = view.bulk && bulkSel.has(t.id);
    // "off" tasks do not count towards the plan; "unlogged" ones are skipped by history.
    const flags = (t.active === false ? " off-task" : "") + (t.logHistory === false ? " unlogged" : "");
    const li = document.createElement("li");
    li.className = "split" + (t.done ? " done" : "") + (!view.bulk && t.id === state.selectedId ? " sel" : "") + (checked ? " checked" : "") + flags;
    li.dataset.id = t.id;
    li.tabIndex = 0;
    if (view.bulk) { li.setAttribute("role", "checkbox"); li.setAttribute("aria-checked", String(checked)); }
    const box = view.bulk ? `<input type="checkbox" tabindex="-1" aria-hidden="true"${checked ? " checked" : ""}>` : "";
    // Two controls instead of five: a library toggle (the one action worth a direct hit) and a
    // menu for the rest. The menu is a popover, so it escapes the row's clipping.
    const home = lastLibEntries ? lastLibEntries.find((e) => e.tasks.some((bp) => nameKey(bp.name) === nameKey(t.name))) || null : setOfTask(t);
    const inLib = !!home && (lastLibEntries ? home.tasks.some((bp) => nameKey(bp.name) === nameKey(t.name)) : taskInLibrary(t));
    // The book button says which set holds this task (the library is folders now), or offers to
    // put it into one when it is not saved.
    const libTitle = inLib ? `In the set “${home.name}” - click to change or remove it` : "Put this task in a saved set";
    const tools = view.bulk ? "" :
      `<span class="tools">` +
      `<button type="button" class="toolLib${inLib ? " on" : ""}" data-act="lib" aria-pressed="${inLib}"` +
      ` title="${esc(libTitle)}"` +
      ` aria-label="${inLib ? `In the set ${esc(home.name)}: change or remove` : "Put this task in a saved set"}">${ICON_BOOK}</button>` +
      `<button type="button" class="toolMore" data-act="more" aria-haspopup="menu" aria-expanded="false"` +
      ` title="More actions" aria-label="More actions for ${esc(t.name)}">${ICON_MORE}</button></span>`;
    const libTag = home ? `<span class="libTag" title="Saved in the set “${esc(home.name)}”">${esc(home.name)}</span>` : "";
    const tags = t.tags.length ? `<span class="tags">${t.tags.map((g) => tagChip(g)).join("")}</span>` : "";
    const badges =
      (t.active === false ? '<span class="badge warn">not counted</span>' : "") +
      (t.logHistory === false ? '<span class="badge">no history</span>' : "");
    // The row must stay clickable for selection, so name editing gets its own small target
    // instead of binding the whole name span (which swallowed the select click).
    const devEdit = devMode() ? '<button type="button" class="devEdit" aria-label="Edit name (dev)" title="Dev mode: edit name">✎</button>' : "";
    li.innerHTML =
      `<span class="name">${box}<span class="nameText">${esc(t.name)}</span>${badges}${devEdit}</span><span class="diff"></span><span class="time"></span>` +
      `<span class="meta"><span class="est">Estimate ${fmt(t.est)}${t.done ? " · finished" : ""}</span>${tags}${libTag}</span>` + tools;
    // A task can be dragged onto a set in the Library dialog to put it there.
    if (!view.bulk) { li.draggable = true; li.dataset.dragTask = t.id; }
    ul.appendChild(li);
    const est = li.querySelector(".est");
    const nameBtn = li.querySelector(".devEdit");
    // Dev mode: make the values clickable. No-ops when dev mode is off.
    markBind(est, "task.est");
    markBind(nameBtn, "task.name");
    refs[t.id] = { diff: li.querySelector(".diff"), time: li.querySelector(".time"), est, nameBtn };
  }

  // Off-Track is always listed last, whatever the search/filters.
  const off = document.createElement("li");
  off.className = "split off" + (!state.selectedId && !view.bulk ? " sel" : "") + (view.bulk ? " nobulk" : "");
  off.dataset.id = "";
  off.tabIndex = 0;
  off.innerHTML = `<span class="name">Off-Track</span><span class="diff"></span><span class="time"></span><span class="meta">Time not spent on a task</span>`;
  ul.appendChild(off);
  refs.off = { diff: off.querySelector(".diff"), time: off.querySelector(".time") };

  const none = state.tasks.length === 0;
  const noMatch = !none && vis.length === 0;
  $("#empty").hidden = !(none || noMatch);
  $("#emptyText").textContent = none
    ? "No tasks yet. Add one with an estimated time to create your first split."
    : "No tasks match your search or filters.";
  $("#emptyClear").hidden = !noMatch;

  $("#finishBtn").disabled = !selTask();
  $("#runBtn").textContent = state.running ? "Pause" : state.totalAccum > 0 ? "Resume" : "Start";

  $("#bulkBtn").textContent = view.bulk ? "Done selecting" : "Select";
  $("#bulkBtn").disabled = !view.bulk && state.tasks.length === 0;
  $("#bulkBar").hidden = !view.bulk;
  const allOn = vis.length > 0 && vis.every((t) => bulkSel.has(t.id));
  $("#bulkCount").textContent = `${bulkSel.size} selected`;
  $("#bulkAll").textContent = allOn ? "Select none" : "Select all shown";
  $("#bulkAll").disabled = vis.length === 0;
  for (const b of ["#bulkDone", "#bulkOpen", "#bulkReset", "#bulkEst", "#bulkDel", "#bulkSave", "#bulkCountAct", "#bulkLog"]) {
    const el = $(b);
    if (el) el.disabled = bulkSel.size === 0;
  }
  const topTotal = $("#total");
  markBind(topTotal, "app.totalAccum");

  updateTimes();
}

/*
 * Dragging a task row onto a set folder. The row carries the id; the library dialog's list owns
 * the drop side (it knows about sets), so all this needs to do is say which task is travelling.
 */
export function wireTaskDrag(el = $("#splits")) {
  el.addEventListener("dragstart", (e) => {
    const li = e.target.closest("li.split[data-drag-task]");
    if (!li) return;
    try {
      e.dataTransfer.setData(TASK_DRAG_TYPE, JSON.stringify({ id: li.dataset.dragTask }));
      e.dataTransfer.setData("text/plain", li.dataset.dragTask);
      e.dataTransfer.effectAllowed = "move";
    } catch {}
    li.classList.add("dragging");
  });
  el.addEventListener("dragend", (e) => e.target.closest?.("li.split")?.classList.remove("dragging"));
}

function setDiff(el, diffMs, dec) {
  el.textContent = fmtDiff(diffMs, dec);
  el.className = el.className.replace(/\b(ahead|behind)\b/g, "").trim() + (diffMs > 0 ? " behind" : " ahead");
}

/*
 * What the page should be showing right now, as one string. The timer (core/ticker.js) compares
 * it between ticks and only redraws when it changed, so an idle page stops touching the DOM.
 * Every value here uses the same rounding updateTimes() writes, or the two would keep disagreeing
 * and the page would repaint on every tick.
 */
export function timesKey() {
  return `${fmt(totalTime())}|${fmt(liveOff())}|${state.selectedId}|${state.running}|${fmt(remainingTotal())}|${
    state.tasks.map((t) => (t.done || live(t) > 0 ? fmt(live(t)) : fmt(t.est))).join(",")}`;
}

/* Cheap update of the numbers only (the timer calls this a few times a second). */
export function updateTimes() {
  if (!refs.off) return;
  const remaining = remainingTotal(); // inactive tasks are excluded inside
  for (const t of state.tasks) {
    const el = live(t);
    const r = refs[t.id];
    if (!r) continue;
    if (t.done || el > 0) {
      r.time.textContent = fmt(el);
      r.time.classList.remove("dim");
      setDiff(r.diff, el - t.est);
    } else {
      r.time.textContent = fmt(t.est);
      r.time.classList.add("dim");
      r.diff.textContent = "";
    }
  }
  const off = liveOff();
  refs.off.time.textContent = fmt(off);
  if (off > 0) setDiff(refs.off.diff, off); else refs.off.diff.textContent = "";

  const totalEl = $("#total");
  if (totalEl && !totalEl.classList.contains("editing")) totalEl.textContent = fmt(totalTime());
  $("#endTime").textContent = remaining > 0
    ? new Date(now() + remaining).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : "--:--";
  $("#endIn").textContent = remaining > 0 ? `in ${fmt(remaining)}` : "nothing left in the plan";

  const t = selTask();
  const cur = t ? live(t) : off;
  const est = t ? t.est : 0;
  $("#curName").textContent = t ? t.name : "Off-Track";
  $("#curTime").textContent = fmt(cur, true);
  const cd = $("#curDiff");
  if (cur > 0) setDiff(cd, cur - est, true); else cd.textContent = "";
}
