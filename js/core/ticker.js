/*
 * The app's only repeating timer.
 *
 * Why not setInterval(updateTimes, 100): a display that goes to sleep - a laptop lid closed
 * overnight, or a paused VM / a long suspend - can leave the page frozen exactly as it was. When
 * the display comes back, an interval that was never paused wakes up mid-callback and the page
 * repaints from a frame that was never finished; the click handlers never get their turn, so the
 * window looks alive but ignores every input until the PWA is relaunched. The pop-out makes it
 * likelier: while the main tab is hidden its interval is throttled, and Chrome re-schedules
 * throttled timers when the machine wakes.
 *
 * This scheduler is deliberately conservative:
 *   - one setTimeout at a time, re-armed by the callback that just ran, so a glitch can never pile
 *     callbacks on top of each other;
 *   - a tick that arrives late (a sleep, a throttled background tab) does not repaint;
 *   - an awake tick repaints nothing unless the value on screen actually changed;
 *   - it stops while the page is hidden and restarts on visibilitychange / pageshow / focus, so
 *     nothing at all runs overnight.
 */
import { docs } from "./dom.js";

const BASE = 200;   // ~5 draws a second is all a tenth-of-a-second timer shows
const LATE = 1500;  // a tick this far past its due time means the page was not running

let draw = () => {};
let keys = () => "";
let interval = BASE;
let timer = null;
let due = 0;
let lastKeys = null;
let started = false;

/* Nothing may repaint while any of our documents is hidden or only prerendering. */
const isFrozen = () => docs().some((d) => d.hidden || d.visibilityState === "prerender");

function schedule(ms) {
  clearTimeout(timer);
  due = Date.now() + ms;
  timer = setTimeout(tick, ms);
}

function stop() {
  if (timer) clearTimeout(timer);
  timer = null;
}

function tick() {
  timer = null;
  if (isFrozen()) return; // the wake-up listeners below start it again
  const late = Date.now() - due > LATE;
  try {
    // A late tick only resets the baseline; the wake-up path does the repaint, next frame.
    const now = late ? null : keys();
    if (now !== null && now !== lastKeys) {
      draw();
      lastKeys = now;
    }
  } catch (e) {
    // One bad repaint must not stop the clock for good.
    console.warn("A timer repaint failed:", e);
    lastKeys = null;
  }
  if (late) {
    wake();
    return;
  }
  /*
   * Re-arm from the clock, not from "now": a chain of setTimeout is otherwise always a little
   * late and drifts - after a long run the minuscule timers lag the real ones. A single long
   * overdue step is never dragged back in one hop; it catches up over a couple of ticks.
   */
  const wait = Math.max(0, due + interval - Date.now());
  schedule(Math.min(wait, interval * 4));
}

/* The page is back: repaint once on the next frame, when the compositor is known to be live. */
function wake() {
  if (isFrozen()) { stop(); return; }
  stop();
  lastKeys = null;
  requestAnimationFrame(() => { if (!isFrozen()) { stop(); schedule(0); } });
}

/* Mouse move / keys / scroll: the first sign that a window that looked stuck is taking input. */
function input() {
  if (!isFrozen() && !timer) { lastKeys = null; schedule(0); }
}

export function startTicker() {
  if (started) return;
  started = true;
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("pageshow", wake);   // a restored-from-freeze tab gets this too
  window.addEventListener("focus", wake);
  window.addEventListener("pagehide", stop);
  // A pop-out window waking up means this page did too, even if nobody told it.
  window.addEventListener("timerorganizer:wake", wake);
  document.addEventListener("pointermove", input, { passive: true });
  document.addEventListener("pointerdown", input, { passive: true });
  document.addEventListener("keydown", input, true);
  if (!isFrozen()) schedule(0);
}

/* main.js hands over the repaint and a cheap summary of what should be on screen. */
export function initTicker({ draw: drawFn, keys: keyFn, intervalMs = BASE }) {
  draw = drawFn;
  keys = keyFn;
  interval = intervalMs;
}

/* Run an interval only while the page can be seen (midnight roll-over, a daily summary, ...). */
export function startWhileVisible(ms, fn) {
  let t = null;
  const halt = () => { if (t) { clearInterval(t); t = null; } };
  const sync = () => { halt(); if (!isFrozen()) t = setInterval(fn, ms); };
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("pageshow", sync);
  sync();
}
