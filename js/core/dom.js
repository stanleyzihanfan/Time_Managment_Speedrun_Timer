export const app = document.getElementById("app");

// The pop-out (Document Picture-in-Picture) window, if open.
export const ui = { pip: null };
export const docs = () => (ui.pip && !ui.pip.closed ? [document, ui.pip.document] : [document]);

/*
 * What travels with #app and what does not.
 *
 *   inside #app (moves to the pop-out with it): the split list, the controls, EVERY <dialog>
 *     (and their contents: #taskDlgTitle, #taskName, #nameHint, #anBody, ...), #popBack
 *   outside #app (always in the main page):     #taskMenu, #toasts, #popNote, #popStuck
 *
 * So neither "always the main page" nor "always this window's document" is right, and looking a
 * control up through #app is not safe either: while a modal dialog is open, #app is inert and its
 * querySelector returns nothing. The rule that holds in every combination is a cascade over both
 * documents, #app's own (wherever it has been moved to) first:
 *
 *   1. the document that holds #app        <- the app itself, dialogs included
 *   2. the main page                       <- #taskMenu, #toasts, #popNote, and #app before it moved
 *   3. the document the user is typing in  <- dialog controls, which are inside #app as well
 */
export const $ = (sel) => {
  const s = String(sel).trim();
  const home = app.isConnected ? app.ownerDocument : document;
  const findIn = (d) => (d && d.querySelector(s)) || null;
  return findIn(home) || findIn(document) || findIn(lastDoc);
};

/*
 * The document the user last pressed a key or a pointer in. Kept because the app can be in either
 * window: shortcuts and dialogs belong to the one being used, not to `document` by definition.
 */
let lastDoc = document;
function note(e) {
  const t = e && e.target;
  if (t && t.ownerDocument) lastDoc = t.ownerDocument;
}

export function trackDocs() {
  for (const d of docs()) {
    if (d.__tmTracked) continue;
    d.__tmTracked = true;
    d.addEventListener("pointerdown", note, { capture: true, passive: true });
    d.addEventListener("keydown", note, { capture: true });
    d.addEventListener("focusin", note, { capture: true });
  }
}
trackDocs();

/* The document holding the app right now: the pop-out once it has adopted #app, else the main page. */
export const appDoc = () => (app.isConnected ? app.ownerDocument : document);
