/*
 * The app's only repeating timer.
 *
 * Earlier versions of this file stopped drawing while the page was hidden, skipped any tick that
 * seemed late, and stopped drawing after the first "late" tick until an event arrived. That fixed
 * the frozen-after-a-night symptom but replaced it with a worse one: a window Chrome considers
 * hidden or occluded (the pop-out covered by another app, the main window behind the pop-out,
 * a laptop that just lost focus) got no draws at all - a clock that looks frozen - and a tick
 * that was merely delayed switched the clock off until some event came along.
 *
 * The rule now is the boring, reliable one:
 *   - one setInterval started at startup and never stopped, cleared or re-armed by anything, so
 *     there is no state a freeze or a wake can leave half-set;
 *   - every tick draws, whatever happened before it: a clock must never wait for an event;
 *   - the interval only changes SPEED - 200 ms while the page is visible, 1 s while it is hidden
 *     or in the background (Chrome throttles everything back there anyway) - and is set back to
 *     200 ms on visibilitychange / pageshow / a wake message from the pop-out;
 *   - 200 ms is on purpose, not "as fast as possible": a fifth of a second cannot drift from the
 *     tenth-of-a-second digits it shows, so the clock steps 0.1, 0.2, ... and never shows a digit
 *     from one tenth next to the seconds of the next (which reads as a jump, then a fall back);
 *   - the draw is cheap: it writes text into the nodes that changed, and a node whose text is
 *     already right is left alone.
 *
 * Nothing here can be "paused": a tick that lands while no timer is running costs a few text
 * comparisons and writes nothing.
 */
import { docs } from "./dom.js";

const BASE = 200;   // ~5 draws a second is all a tenth-of-a-second timer shows
const SLOW = 1000;  // what a hidden / background page needs, and what it gets anyway

let draw = () => {};
let base = BASE;    // the awake speed (set by initTicker)
let interval = 0;   // the speed the clock is running at now
let clock = null;
let started = false;

/* Any of our documents hidden (main page, or the pop-out that holds the app) = slow down. */
const anyHidden = () => docs().some((d) => d.hidden || d.visibilityState === "prerender");

function start() {
  interval = anyHidden() ? SLOW : base;
  if (clock) clearInterval(clock);
  clock = setInterval(tick, interval);
}

let lastDraw = 0;

function tick() {
  // Read the state fresh each tick: the page may have been hidden without an event we saw.
  if ((anyHidden() ? SLOW : base) !== interval) { start(); return; }
  paint();
}

function paint() {
  lastDraw = Date.now();
  try { draw(); } catch (e) { console.warn("A timer repaint failed:", e); }
}

/*
 * "Draw now" for code that has just changed the clock (start / pause / select). The interval was
 * put at 200 ms so that a tenth-of-a-second display is never more than one tenth behind: a draw
 * arriving between two tenths would show the last one's digit with the next one's seconds - a
 * clock that jumps a second ahead and falls back. So an immediate draw is delivered on the next
 * tenth boundary, where it shows exactly what the interval would have shown.
 */
export function drawSoon() {
  const wait = 100 - (Date.now() % 100);
  setTimeout(() => { if (!anyHidden() && Date.now() - lastDraw >= 20) paint(); }, wait);
}

export function startTicker() {
  if (started) return;
  started = true;
  start();
  // The only job of these is to get back to full speed the moment the page can be seen again.
  document.addEventListener("visibilitychange", start);
  window.addEventListener("pageshow", start);   // a restored-from-freeze tab gets this too
  window.addEventListener("focus", start);
  // A pop-out window waking up means this page did too, even if nobody told it.
  window.addEventListener("timerorganizer:wake", start);
}

/* main.js hands over the repaint and its awake speed. */
export function initTicker({ draw: drawFn, intervalMs = BASE }) {
  draw = drawFn;
  base = intervalMs;
  if (started) start();
}

/* Run an interval only while the page can be seen (midnight roll-over, a daily summary, ...). */
export function startWhileVisible(ms, fn) {
  let t = null;
  const halt = () => { if (t) { clearInterval(t); t = null; } };
  const sync = () => { halt(); if (!anyHidden()) t = setInterval(fn, ms); };
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("pageshow", sync);
  sync();
}
