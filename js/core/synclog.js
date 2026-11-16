// Sync activity log + status, so the Settings box can explain what actually happened.
// No network code and no app state live here: this is a plain sink that sync.js writes to.
const MAX = 40;
const lines = [];
let lastResult = null;   // { at, pushed, pulled, merged, conflicts, skipped, error }

export function logSync(line) {
  lines.push({ at: Date.now(), line });
  while (lines.length > MAX) lines.shift();
  for (const fn of listeners) fn();
}

export function setSyncResult(result) {
  lastResult = { at: Date.now(), ...result };
  for (const fn of listeners) fn();
}

export const getSyncResult = () => lastResult;
export const getSyncLog = () => lines.slice().reverse();

const listeners = [];
export function onSyncLog(fn) { listeners.push(fn); }
