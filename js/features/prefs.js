// Per-device preferences: theme, list sort, dev mode, sync switch, history cap.
// Readable from core modules (runs.js needs historyCap), so it must not import app state.
import { PREF_KEY, DEFAULT_HISTORY_CAP } from "../core/constants.js";
import { docs } from "../core/dom.js";

const DEFAULTS = {
  theme: "system",
  sort: "created",
  sortDir: "asc",
  devMode: false,
  syncEnabled: true,
  historyCap: DEFAULT_HISTORY_CAP,
  // Last analytics view, so reopening the dialog lands where you left off.
  anTimeframe: "30d",
  anCompare: true,
  anSort: "total",
  anChart: "total",
  anOrient: "v",
};

function loadPrefs() {
  const out = { ...DEFAULTS };
  try {
    const raw = JSON.parse(localStorage.getItem(PREF_KEY) || "{}");
    for (const k of Object.keys(DEFAULTS)) if (k in raw) out[k] = raw[k];
  } catch {}
  return out;
}

export const prefs = loadPrefs();

export function savePrefs() {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch {}
}

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

export function applyPrefs() {
  const theme = prefs.theme === "system" ? (darkQuery.matches ? "dark" : "light") : prefs.theme;
  for (const d of docs()) d.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === "light" ? "#f3f5f9" : "#1c2331";
}

/* Dev mode: stored per device, but only honoured while the page was opened with ?dev=1
   (or unlocked by a long-press on the version line). Never synced. */
let devUnlocked = false;
export const devMode = () => prefs.devMode && devUnlocked;
export function unlockDev(force) {
  devUnlocked = force !== undefined ? !!force : true;
  if (force) { prefs.devMode = true; savePrefs(); }
}
export function devUnlockedNow() { return devUnlocked; }

export function initPrefs() {
  try {
    const q = new URLSearchParams(location.search);
    if (q.has("dev")) unlockDev(true);
    else devUnlocked = false; // ?dev=1 required each visit; the stored flag can't re-arm by itself
  } catch {}
  darkQuery.addEventListener("change", () => { if (prefs.theme === "system") applyPrefs(); });
}
