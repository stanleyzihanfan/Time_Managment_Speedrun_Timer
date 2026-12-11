// Toast notifications. Types: "success" (green), "error" (red), "info".
import { $, app } from "../core/dom.js";
import { PENDING_TOAST_KEY } from "../core/constants.js";

/*
 * A dialog opened with showModal() makes everything outside it inert, so a toast that lives in
 * <body> is visible but unreachable: its "Undo" cannot be clicked. While a modal dialog is open,
 * the toast container is moved inside it (the last dialog in the open list), and put back in
 * <body> as soon as none is left. The popover is for the non-modal case, where it also has to
 * paint above a plain pop-out window.
 */
const OPEN_DIALOGS = "dialog[open]";

/*
 * The dialogs live inside #app, so in the pop-out they are in that window's document, while the
 * toast box itself stays in the main page until a modal adopts it. Look for the open dialogs in
 * the document holding the app (a dialog in either window is still focused the same way), falling
 * back to the box's own page when there is no #app there.
 */
const appDocNow = () => (app.isConnected ? app.ownerDocument : document);

function homeFor(box) {
  const doc = appDocNow();
  const open = [...doc.querySelectorAll(OPEN_DIALOGS)];
  const target = open[open.length - 1];
  if (target && !target.contains(box)) target.appendChild(box);
  else if (!target && box.parentElement !== doc.body) doc.body.appendChild(box);
  return !!target;
}

function popoverShow(box) {
  homeFor(box);
  try {
    if (!box.showPopover) return;
    if (box.matches(":popover-open")) box.hidePopover();
    box.showPopover(); // re-showing moves it above any open dialog
  } catch { /* popover unsupported: the plain fixed box still works */ }
}
function popoverHide(box) {
  try { if (box.hidePopover && box.matches(":popover-open")) box.hidePopover(); } catch {}
  // Nothing open any more: the box goes home so the next modal can adopt it again.
  if (!appDocNow().querySelector(OPEN_DIALOGS)) homeFor(box);
}

export function toast(message, { type = "info", action = null, ms } = {}) {
  const box = $("#toasts");
  const doc = box.ownerDocument;
  const el = doc.createElement("div");
  el.className = "toast " + type;
  el.setAttribute("role", type === "error" ? "alert" : "status");
  const text = doc.createElement("span");
  text.textContent = message;
  el.append(text);

  const remove = () => {
    el.remove();
    if (!box.children.length) popoverHide(box);
  };
  if (action) {
    const b = doc.createElement("button");
    b.type = "button";
    b.textContent = action.label;
    b.onclick = (e) => { e.stopPropagation(); action.run(); remove(); };
    el.append(b);
  }
  el.onclick = remove;

  while (box.children.length >= 3) box.firstChild.remove();
  box.append(el);
  popoverShow(box);
  setTimeout(remove, ms ?? (type === "error" ? 7000 : action ? 6000 : 4000));
}

/* For actions that reload the page: show the toast after the reload. */
export function toastAfterReload(message, type = "info") {
  try { sessionStorage.setItem(PENDING_TOAST_KEY, JSON.stringify({ message, type })); } catch {}
}
export function showPendingToast() {
  try {
    const p = JSON.parse(sessionStorage.getItem(PENDING_TOAST_KEY));
    sessionStorage.removeItem(PENDING_TOAST_KEY);
    if (p) toast(p.message, { type: p.type });
  } catch {}
}
