// The settings dialog: appearance, history cap, dev mode. (Sync controls live in sync.js.)
import { $ } from "../core/dom.js";
import { prefs, savePrefs, applyPrefs, devMode, unlockDev } from "./prefs.js";
import { popOut, closePip, updatePopUI } from "./popout.js";
import { updateSyncUI, fillCfgText } from "./sync.js";
import { enforceCap, persistRuns, capIsForever } from "../core/runs.js";
import { toast } from "../ui/toast.js";
import { refresh } from "../core/view.js";
import { openDevJson } from "./inspector.js";

export function initSettings() {
  $("#settingsBtn").onclick = () => {
    fillCfgText();
    updateSyncUI();
    $("#themeSel").value = prefs.theme;
    $("#syncToggle").checked = prefs.syncEnabled !== false;
    $("#historyCap").value = String(prefs.historyCap);
    // Dev mode only exists while ?dev=1 is on the URL: with it off there is no switch to show.
    const dev = devMode();
    $("#devBlock").hidden = !dev;
    if (dev) {
      $("#devModeChk").checked = true;
      $("#devHint").textContent = "Click any value on the main screen or in analytics to edit it. A running task's time stays locked.";
      $("#devJsonRow").hidden = false;
    }
    updatePopUI();
    $("#settingsDlg").showModal();
  };
  $("#settingsClose").onclick = () => $("#settingsDlg").close();

  $("#themeSel").onchange = (e) => { prefs.theme = e.target.value; savePrefs(); applyPrefs(); };

  // History cap: 0 or -1 = keep forever.
  $("#historyCap").onchange = (e) => {
    const n = parseInt(e.target.value, 10);
    prefs.historyCap = Number.isFinite(n) ? n : 0;
    savePrefs();
    const removed = enforceCap();
    persistRuns();
    toast(capIsForever() ? "History will be kept forever." : `Keeping the newest ${prefs.historyCap} runs${removed ? ` (removed ${removed})` : ""}.`, "info");
  };

  // Dev mode is on for the whole visit once ?dev=1 was used; unticking it only turns the
  // click-to-edit affordances off for this session (the flag itself is not persisted).
  $("#devModeChk").onchange = (e) => {
    if (e.target.checked) unlockDev(true);
    else { unlockDev(false); prefs.devMode = false; savePrefs(); }
    toast(e.target.checked ? "Dev mode on: click any value to edit it." : "Dev mode off (reload with ?dev=1 to get it back).", "info");
    refresh();
  };

  $("#devJsonBtn").onclick = openDevJson;

  // The checkbox just mirrors whether the pop-out is open (see updatePopUI).
  $("#topChk").onchange = (e) => {
    if (e.target.checked) {
      $("#settingsDlg").close();
      popOut();
    } else {
      closePip();
    }
  };
}
