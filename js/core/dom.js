export const app = document.getElementById("app");

/*
 * Dialogs (and the toast popover) render in the top layer, not in the page flow, so they are
 * looked for on the whole document whether or not #app has been moved into the pop-out window.
 * Looking for them *through* #app made correctness depend on pointer position: right after a click
 * inside a dialog, app.querySelector() still hit the open dialog and returned null for anything
 * else, so the escalation to document.querySelector never ran and a dialog that was in fact open
 * looked missing. Everything inside a dialog (its .dlgBody, its dynamic panels) is reached through
 * that dialog, so this one rule covers them too.
 */
const IN_DIALOG = /^#(?:[\w-]*(?:dlg|dialog)|dialog\b)|^#toasts\b/i;
export const $ = (s) => (IN_DIALOG.test(String(s).trim()) ? document.querySelector(s) : app.querySelector(s) || document.querySelector(s));

// The pop-out (Document Picture-in-Picture) window, if open.
export const ui = { pip: null };
export const docs = () => (ui.pip ? [document, ui.pip.document] : [document]);
