/*
 * The app's clock: one setInterval started at startup that always runs - the same thing this app
 * used before there was a scheduler here, and that behaviour has always looked right: the tenths
 * are redrawn ten times a second, in the main window and in the pop-out alike.
 *
 * The two things that looked wrong since - the clock stepping two or three tenths at a time, and
 * stepping a whole second at a time with the main window minimized - were both introduced by
 * making the interval change with the page's visibility. So there is none of that here: the tick
 * never stops, never slows down and never re-arms, whatever any of our documents report as hidden.
 * (The pop-out exists precisely so the app can sit behind other windows; a clock that is only
 * right while you look straight at the main window is the wrong clock.)
 *
 * A tick draws whenever the timer is running and writes nothing when it is not, and the draw
 * itself (ui/render.js updateTimes) only writes nodes whose text changed - ten cheap ticks a
 * second cost less than one heavy one.
 */
import { state } from "./state.js";

const TICK = 100;

let draw = () => {};
let clock = null;

function start(ms) {
  if (clock) clearInterval(clock);
  clock = setInterval(() => {
    // A stopped timer has nothing to redraw: no cost, and no writes while the app sits idle.
    if (!state.running) return;
    try { draw(); } catch (e) { console.warn("A timer repaint failed:", e); }
  }, ms);
}

export function startTicker() {
  if (!clock) start(TICK);
}

/* main.js hands over the repaint. */
export function initTicker({ draw: drawFn, intervalMs = TICK }) {
  draw = drawFn;
  start(intervalMs);
}

/* Draw now, for a change the user just made (start / pause): no waiting for the next tick. */
export function drawSoon() {
  try { draw(); } catch (e) { console.warn("A timer repaint failed:", e); }
}
