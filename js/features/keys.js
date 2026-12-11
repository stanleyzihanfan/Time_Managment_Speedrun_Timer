// Keyboard shortcuts: Space = start/pause, Enter = finish the selected split.
import { toggleRun, finish } from "./tasks.js";
import { app } from "../core/dom.js";

export function onKey(e) {
  if (e.target.closest && e.target.closest("input, textarea, select, dialog, button, li.split")) return;
  /*
   * One modal at a time is the rule; a shortcut that opens another one has to wait its turn. The
   * dialogs are inside #app, so they are in whichever window holds it - never in `document` of the
   * page that dispatched the shortcut, which is the main page once the app has been popped out.
   */
  const home = app.isConnected ? app.ownerDocument : document;
  if (home.querySelector("dialog[open]")) return;
  if (e.code === "Space") { e.preventDefault(); toggleRun(); }
  else if (e.key === "Enter") finish();
}
