// Optional Firestore sync. Config is pasted by the user in Settings and stored on this device.
//
// Shape (all under users/{uid}/):
//   data/timer        live tasks + timer                 (one doc, last-writer-wins by updatedAt)
//   library/{id}      one saved set per doc              (per-item last-writer-wins + tombstones)
//   runs/{id}         one history entry per doc          (per-item last-writer-wins + tombstones)
//   meta/settings     { historyCap }                     (synced setting)
//
// Why per item: the old "push the whole blob" model meant two devices editing different saved sets
// clobbered each other, and a delete on one device came back from the other's stale copy.
// Deletes are tombstones ({ deletedAt }), because "missing here" is indistinguishable from
// "device B hasn't pushed it yet".
import { $ } from "../core/dom.js";
import { CFG_KEY } from "../core/constants.js";
import { state, replaceState, sanitize, persist } from "../core/state.js";
import { refresh } from "../core/view.js";
import { toast, toastAfterReload } from "../ui/toast.js";
import { prefs, savePrefs } from "./prefs.js";
import * as lib from "../core/library.js";
import * as runs from "../core/runs.js";
import { logSync, setSyncResult, getSyncLog, onSyncLog } from "../core/synclog.js";

let fb = null, user = null, unsub = null, pushTimer = null, metaUnsub = null;
let initFailed = false;
let lastSync = null;
let msg = null;
let lastErrToast = 0;
let syncing = false;

const syncOn = () => prefs.syncEnabled !== false;

/* ---------- friendly errors ---------- */
const ERRORS = {
  "invalid-credential": "Wrong email or password.",
  "wrong-password": "Wrong email or password.",
  "user-not-found": "Wrong email or password.",
  "invalid-email": "That email address doesn't look right.",
  "email-already-in-use": "That email already has an account. Try Sign in instead.",
  "weak-password": "Password is too weak. Use at least 6 characters.",
  "missing-password": "Enter a password.",
  "too-many-requests": "Too many attempts. Wait a bit and try again.",
  "network-request-failed": "Network error. Check your connection.",
  "operation-not-allowed": "Email/password sign-in isn't enabled in your Firebase project.",
  "permission-denied": "Firestore refused the request. Check your Firestore security rules.",
  "unauthenticated": "You're signed out. Sign in again to sync.",
  "unavailable": "Couldn't reach Firebase. Check your connection.",
};
function friendly(e) {
  const code = String((e && e.code) || "").replace(/^auth\//, "");
  return ERRORS[code] || (code ? "Sync error: " + code : (e && e.message) || "Something went wrong.");
}

function report(text, kind = "info", { toastIt = true } = {}) {
  msg = { text, kind };
  if (toastIt) toast(text, { type: kind });
  updateSyncUI();
}

/* ---------- settings UI ---------- */
const hasCfg = () => !!localStorage.getItem(CFG_KEY);

function mode() {
  if (!hasCfg()) return "none";
  if (!syncOn()) return "off";
  if (initFailed) return "unavailable";
  if (!fb) return "loading";
  return user ? "in" : "out";
}

const LABELS = {
  none: ["Not configured", "Paste your Firebase config below to enable sync."],
  off: ["Sync paused", "Sync is turned off on this device. Nothing is read or written."],
  loading: ["Loading", "Loading sync…"],
  unavailable: ["Unavailable", "Couldn't load sync (offline or bad config)."],
  out: ["Signed out", "Sign in to sync your tasks across devices."],
  in: ["Signed in", ""],
};

export function updateSyncUI() {
  const m = mode();
  const st = $("#syncState");
  if (st) st.dataset.mode = m;
  const pill = $("#syncPill");
  if (pill) pill.textContent = LABELS[m][0];
  const line = $("#syncStatus");
  if (line) {
    line.textContent = m === "in"
      ? (user.email || "your account") + (lastSync ? " · last synced " + lastSync.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "")
      : LABELS[m][1];
  }
  const authBox = $("#authBox"), signedBox = $("#signedBox");
  if (authBox) authBox.hidden = m !== "out";
  if (signedBox) signedBox.hidden = m !== "in";
  const clr = $("#cfgClear");
  if (clr) clr.hidden = m === "none";
  const tog = $("#syncToggle");
  if (tog) tog.checked = syncOn();
  const force = $("#syncNowBtn");
  if (force) {
    force.disabled = m !== "in" || syncing;
    force.textContent = syncing ? "Syncing…" : "Force sync now";
  }
  const n = $("#syncMsg");
  if (n) {
    n.hidden = !msg;
    if (msg) { n.textContent = msg.text; n.className = "notice " + msg.kind; }
  }
  const logBox = $("#syncLog");
  if (logBox) {
    const lines = getSyncLog();
    logBox.innerHTML = lines.length
      ? lines.map((l) => `<div><span class="muted">${new Date(l.at).toLocaleTimeString()}</span> ${l.line}</div>`).join("")
      : '<div class="muted">No sync activity yet.</div>';
  }
}

export function fillCfgText() {
  const cfg = localStorage.getItem(CFG_KEY);
  if (cfg) $("#cfgText").value = JSON.stringify(JSON.parse(cfg), null, 2);
}

/* ---------- Firebase ---------- */
function parseCfg(txt) {
  const o = {};
  for (const m of txt.matchAll(/["']?(\w+)["']?\s*:\s*["']([^"']*)["']/g)) o[m[1]] = m[2];
  return o.apiKey && o.projectId ? o : null;
}

async function initFirebase() {
  const cfg = localStorage.getItem(CFG_KEY);
  if (!cfg || fb || !syncOn()) return; // sync off == SDK never even loads
  try {
    const base = "https://www.gstatic.com/firebasejs/10.14.1/";
    const [appM, A, F] = await Promise.all([
      import(base + "firebase-app.js"),
      import(base + "firebase-auth.js"),
      import(base + "firebase-firestore.js"),
    ]);
    const fbApp = appM.initializeApp(JSON.parse(cfg));
    fb = { A, F, auth: A.getAuth(fbApp), db: F.getFirestore(fbApp) };
    A.onAuthStateChanged(fb.auth, (u) => {
      user = u;
      if (u && syncOn()) { startListen(); forceSync({ quiet: true }); }
      else { stopListen(); if (!u) lastSync = null; }
      updateSyncUI();
    });
  } catch {
    initFailed = true;
    report("Sync unavailable (offline or bad config).", "error", { toastIt: false });
  }
}

const liveRef = () => fb.F.doc(fb.db, "users", user.uid, "data", "timer");
const colRef = (name) => fb.F.collection(fb.db, "users", user.uid, name);
const metaRef = () => fb.F.doc(fb.db, "users", user.uid, "meta", "settings");

/* ---------- live doc (tasks + timer) ---------- */
function startListen() {
  stopListen();
  unsub = fb.F.onSnapshot(liveRef(), (snap) => {
    if (!syncOn() || snap.metadata.hasPendingWrites) return;
    if (!snap.exists()) { push(); return; }
    const r = snap.data();
    if (r.updatedAt > state.updatedAt) {
      try {
        const s = sanitize(JSON.parse(r.json));
        s.updatedAt = r.updatedAt;
        replaceState(s);
        persist();
        refresh();
        lastSync = new Date();
        logSync("Pulled newer tasks + timer");
        report("Loaded newer data from the cloud.", "info");
      } catch {
        report("Remote data was unreadable.", "error");
      }
    } else if (r.updatedAt < state.updatedAt) {
      push();
    } else {
      lastSync = new Date();
      updateSyncUI();
    }
  }, (err) => report(friendly(err), "error"));

  metaUnsub = fb.F.onSnapshot(metaRef(), (snap) => {
    if (!syncOn() || !snap.exists()) return;
    const cap = Number(snap.data().historyCap);
    if (Number.isFinite(cap) && cap !== Number(prefs.historyCap)) {
      prefs.historyCap = cap;
      savePrefs();
      runs.enforceCap();
      runs.persistRuns();
      logSync(`History cap set from cloud: ${cap <= 0 ? "forever" : cap}`);
      updateSyncUI();
    }
  });
}

function stopListen() {
  if (unsub) { unsub(); unsub = null; }
  if (metaUnsub) { metaUnsub(); metaUnsub = null; }
}

export function schedulePush() {
  if (!user || !fb || !syncOn()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => push(), 800);
}

async function push() {
  if (!user || !fb || !syncOn()) return;
  try {
    await fb.F.setDoc(liveRef(), { json: JSON.stringify(state), updatedAt: state.updatedAt });
    await fb.F.setDoc(metaRef(), { historyCap: Number(prefs.historyCap) }, { merge: true }).catch(() => {});
    lastSync = new Date();
    if (msg && msg.kind === "error") msg = null;
    updateSyncUI();
  } catch (e) {
    const t = Date.now();
    const loud = t - lastErrToast > 15000;
    if (loud) lastErrToast = t;
    report(friendly(e), "error", { toastIt: loud });
  }
}

/* ---------- per-item collections ---------- */
/*
 * Reconcile one collection both ways.
 *   localItems : [{ id, updatedAt }]   what we have now
 *   tombstones : { id: deletedAt }
 *   adopt(doc) : merge a remote doc into local storage (caller persists)
 * Conflict rule: the side with the newer updatedAt wins; a tombstone wins if it is newer than
 * the doc it is about. Returns counters for the force-sync report.
 */
async function reconcile(name, localItems, tombstones, adopt, removeLocal) {
  const stats = { pushed: 0, pulled: 0, merged: 0, conflicts: 0 };
  const snap = await fb.F.getDocs(colRef(name));
  const remote = new Map();
  snap.forEach((d) => remote.set(d.id, d.data()));
  const local = new Map(localItems.map((x) => [x.id, x]));
  const batch = [];

  for (const [id, item] of local) {
    const r = remote.get(id);
    const tomb = tombstones[id];
    if (r && Number(r.deletedAt) && Number(r.deletedAt) >= Number(item.updatedAt)) {
      removeLocal(id); // deleted elsewhere, after we last changed it
      continue;
    }
    if (tomb && (!r || Number(tomb) >= Number(r.updatedAt || 0))) {
      batch.push({ id, data: { deletedAt: tomb } }); // propagate our delete
      stats.pushed++;
      continue;
    }
    if (!r) { batch.push({ id, data: item.doc }); stats.pushed++; continue; }
    const rUp = Number(r.updatedAt) || 0;
    const lUp = Number(item.updatedAt) || 0;
    if (rUp > lUp) { adopt(r); stats.pulled++; }
    else if (lUp > rUp) { batch.push({ id, data: item.doc }); stats.pushed++; }
    else stats.merged++;
  }

  for (const [id, r] of remote) {
    if (local.has(id)) continue;
    if (Number(r.deletedAt)) { if (!tombstones[id]) removeLocal(id); continue; }
    const tomb = tombstones[id];
    if (tomb && Number(tomb) >= (Number(r.updatedAt) || 0)) {
      batch.push({ id, data: { deletedAt: tomb } });
      stats.pushed++;
      continue;
    }
    adopt(r);
    stats.pulled++;
  }

  for (const b of batch) await fb.F.setDoc(fb.F.doc(colRef(name), b.id), b.data);
  return stats;
}

// A set syncs whole: its own tags and its member list travel with it, and cleanEntry() gives the
// two devices the same shape (one member per task name) whichever way the doc arrives.
const libDoc = (e) => ({ updatedAt: e.updatedAt || e.createdAt || 0, json: e });

function adoptLibraryDoc(r) {
  if (!r || !r.json) return;
  const incoming = lib.cleanEntry(r.json);
  const existing = lib.findEntry(incoming.id);
  if (existing) Object.assign(existing, incoming);
  else lib.store.entries.push(incoming);
}

/* Runs are synced whole as well (schema 3 gave every split an id), so a moved or merged point
 * arrives on the other device with the rest of its run. Cleaned on the way in, like on load. */
function adoptRunDoc(r) {
  if (!r || !r.json) return;
  const incoming = runs.cleanRun(r.json);
  if (!incoming.id) return;
  const i = runs.store.runs.findIndex((x) => x.id === incoming.id);
  if (i >= 0) runs.store.runs[i] = incoming;
  else runs.store.runs.push(incoming);
  runs.store.runs.sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));
}

/* ---------- force sync ---------- */
/*
 * One explicit two-way pass: push local changes, pull remote ones, report what happened.
 * Also usable when listeners have gone stale, so it doubles as the "something looks wrong" button.
 */
export async function forceSync({ quiet = false } = {}) {
  if (!syncOn()) { if (!quiet) report("Sync is turned off on this device.", "info"); return null; }
  if (!fb) { if (!quiet) report("Sync isn't ready yet. Try again in a moment.", "error"); return null; }
  if (!user) { if (!quiet) report("Sign in first to sync.", "error"); return null; }
  if (syncing) return null;
  syncing = true;
  updateSyncUI();
  try {
    // 1. live tasks + timer
    await push();
    const live = await fb.F.getDoc(liveRef());
    if (live.exists()) {
      const r = live.data();
      if (Number(r.updatedAt) > Number(state.updatedAt)) {
        const s = sanitize(JSON.parse(r.json));
        s.updatedAt = r.updatedAt;
        replaceState(s);
        persist();
        refresh();
      }
    }

    // 2. library + history, item by item
    const libStats = await reconcile(
      "library",
      lib.store.entries.map((e) => ({ id: e.id, updatedAt: e.updatedAt || e.createdAt || 0, doc: libDoc(e) })),
      lib.store.tombstones,
      adoptLibraryDoc,
      (id) => { lib.store.entries = lib.store.entries.filter((e) => e.id !== id); }
    );
    const runStats = await reconcile(
      "runs",
      runs.store.runs.map((r) => ({ id: r.id, updatedAt: r.endedAt || 0, doc: { updatedAt: r.endedAt || 0, json: r } })),
      runs.store.tombstones,
      adoptRunDoc,
      (id) => { runs.store.runs = runs.store.runs.filter((r) => r.id !== id); }
    );
    lib.persistLibrary();
    runs.enforceCap();
    runs.persistRuns();

    const total = {
      pushed: libStats.pushed + runStats.pushed,
      pulled: libStats.pulled + runStats.pulled,
      merged: libStats.merged + runStats.merged,
      conflicts: libStats.conflicts + runStats.conflicts,
    };
    setSyncResult(total);
    lastSync = new Date();
    logSync(`Force sync: ↑${total.pushed} pushed, ↓${total.pulled} pulled, =${total.merged} unchanged`);
    if (!quiet) {
      report(`Sync done: ↑${total.pushed} pushed, ↓${total.pulled} pulled, ${total.merged} unchanged.`, "success");
    }
    refresh();
    return total;
  } catch (e) {
    report(friendly(e), "error");
    return null;
  } finally {
    syncing = false;
    updateSyncUI();
  }
}

/* ---------- auth ---------- */
async function doAuth(isSignUp) {
  if (!fb) { report("Sync isn't ready yet. Try again in a moment.", "error"); return; }
  const email = $("#email").value.trim(), pw = $("#password").value;
  if (!email || !pw) { report("Enter an email and password first.", "error"); return; }
  const btns = [$("#signInBtn"), $("#signUpBtn")];
  btns.forEach((b) => { b.disabled = true; });
  try {
    const fn = isSignUp ? "createUserWithEmailAndPassword" : "signInWithEmailAndPassword";
    const cred = await fb.A[fn](fb.auth, email, pw);
    $("#password").value = "";
    const who = cred.user.email || email;
    report(isSignUp ? `Account created. Signed in as ${who}.` : `Signed in as ${who}.`, "success");
  } catch (e) {
    report(friendly(e), "error");
  } finally {
    btns.forEach((b) => { b.disabled = false; });
  }
}

/* Turning sync back on has to rebuild the listener and reconcile once. */
export async function setSyncEnabled(on) {
  prefs.syncEnabled = !!on;
  savePrefs();
  if (!on) {
    stopListen();
    logSync("Sync turned off: reads and writes disabled");
    report("Sync off. Nothing is read or written on this device.", "info");
    return;
  }
  logSync("Sync turned on");
  await initFirebase();
  updateSyncUI();
  if (user) { startListen(); await forceSync({ quiet: true }); }
  toast("Sync on.", { type: "success" });
}

export function initSync() {
  $("#cfgSave").onclick = () => {
    const cfg = parseCfg($("#cfgText").value);
    if (!cfg) { report("Couldn't find apiKey and projectId in that text.", "error"); return; }
    localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    toastAfterReload("Firebase config saved. Sign in to start syncing.", "success");
    location.reload();
  };
  $("#cfgClear").onclick = () => {
    localStorage.removeItem(CFG_KEY);
    toastAfterReload("Firebase config removed. Sync is off.", "info");
    location.reload();
  };
  const tog = $("#syncToggle");
  if (tog) tog.onchange = (e) => setSyncEnabled(e.target.checked);
  const now = $("#syncNowBtn");
  if (now) now.onclick = () => forceSync();
  $("#signInBtn").onclick = () => doAuth(false);
  $("#signUpBtn").onclick = () => doAuth(true);
  $("#password").addEventListener("keydown", (e) => { if (e.key === "Enter") doAuth(false); });
  $("#signOutBtn").onclick = async () => {
    try {
      await fb.A.signOut(fb.auth);
      report("Signed out. Your data stays on this device.", "success");
    } catch (e) {
      report(friendly(e), "error");
    }
  };
  onSyncLog(() => { if ($("#settingsDlg") && $("#settingsDlg").open) updateSyncUI(); });
  if (syncOn()) initFirebase();
}
