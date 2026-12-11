// "Always on top": moves the app into a small Document Picture-in-Picture window.
import { $, app, ui, trackDocs } from "../core/dom.js";
import { applyPrefs } from "./prefs.js";
import { onKey } from "./keys.js";
import { toast } from "../ui/toast.js";
import { refresh } from "../core/view.js";

export const pipSupported = "documentPictureInPicture" in window;

/* A pop-out window that is closed (or never got the app) leaves it in the main page. */
function bringAppHome() {
  if (app.parentElement && app.parentElement !== document.body) document.body.prepend(app);
  ui.pip = null;
  updatePopUI();
  refresh();
  // The app is back in this document: its shortcuts answer here again (see main.js).
  document.dispatchEvent(new Event("timerorganizer:unpop"));
}

/*
 * Move #app into the pop-out once its document is really live.
 *
 * A pop-out opened just before the machine sleeps (or a window Chrome restores on wake) can hand
 * back a document that is still loading. Appending into that one leaves a blank window, and the
 * pagehide listener then moves a possibly half-adopted #app back - the broken state that only a
 * relaunch clears. Waiting for `readyState` / the window's own `pageshow` means the window is
 * complete before anything is adopted, and a window that closes first simply changes nothing.
 */
function adopt(w) {
  const give = () => {
    if (!ui.pip || ui.pip !== w || w.document.readyState === "loading") return;
    if (!w.document.body || w.document.body.contains(app)) return;
    try { w.document.body.append(app); } catch { bringAppHome(); }
  };
  if (w.document.readyState === "complete") give();
  else w.addEventListener("pageshow", give, { once: true });
}

export async function popOut() {
  if (!pipSupported || ui.pip) return;
  try {
    const w = await window.documentPictureInPicture.requestWindow({ width: 360, height: 520 });
    ui.pip = w;
    for (const ss of [...document.styleSheets]) {
      try {
        const st = w.document.createElement("style");
        st.textContent = [...ss.cssRules].map((r) => r.cssText).join("\n");
        w.document.head.appendChild(st);
      } catch {
        if (ss.href) {
          const l = w.document.createElement("link");
          l.rel = "stylesheet";
          l.href = ss.href;
          w.document.head.appendChild(l);
        }
      }
    }
    w.document.title = document.title;
    applyPrefs();
    // Input in the pop-out window must resolve dialogs back in the main page (see dom.js).
    trackDocs();
    adopt(w);
    w.document.addEventListener("keydown", onKey);
    // A hidden pop-out means nothing repaints there; the app waits for one of these instead.
    w.document.addEventListener("visibilitychange", () => {
      if (!w.document.hidden) window.dispatchEvent(new Event("timerorganizer:wake"));
    });
    w.addEventListener("pagehide", () => {
      bringAppHome();
    });
    /*
     * Coming back from a sleep: the window wakes with it, so repaint from that side as well. The
     * tick is shared with this document, which may not have seen a visibilitychange of its own.
     */
    w.addEventListener("pageshow", () => {
      window.dispatchEvent(new Event("timerorganizer:wake"));
      refresh();
    });
    w.addEventListener("focus", () => window.dispatchEvent(new Event("timerorganizer:wake")));
    // The app now lives in another document: the host page hands over its own shortcuts.
    document.dispatchEvent(new Event("timerorganizer:popout"));
  } catch {
    ui.pip = null;
    toast("Couldn't open the pop-out window.", { type: "error" });
  }
  updatePopUI();
}

export function closePip() { if (ui.pip) ui.pip.close(); }

/* Keeps the button, the "timer is in the pop-out" note and the settings checkbox in step with reality. */
export function updatePopUI() {
  const open = !!(ui.pip && !ui.pip.closed);
  if (!open && ui.pip) bringAppHome();
  $("#popBtn").hidden = !pipSupported || open;
  document.getElementById("popNote").hidden = !open;
  const chk = $("#topChk");
  chk.checked = open;
  chk.disabled = !pipSupported;
  $("#topNote").textContent = pipSupported
    ? "Opens the timer in a small pop-out window that stays above other apps. Close it to come back here."
    : "Not supported in this browser. Needs desktop Chrome or Edge 116 or newer.";
  // Only shown when the app itself is not in this page: the hint is about a state it cannot see.
  const stuck = document.getElementById("popStuck");
  if (stuck) stuck.hidden = !open || !!app.parentElement;
}

export function initPopout() {
  $("#popBtn").onclick = popOut;
  $("#popBack").onclick = closePip;
  // A window closed while this page was asleep fires no event we can rely on: check on wake.
  for (const ev of ["pageshow", "focus", "visibilitychange"]) window.addEventListener(ev, updatePopUI);
}
