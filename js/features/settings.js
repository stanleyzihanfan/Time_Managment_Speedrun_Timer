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
    $("#devModeChk").checked = devMode();
    // The switch only appears once ?dev=1 has been used on this device.
    $("#devModeChk").disabled = !prefs.devMode && !new URLSearchParams(location.search).has("dev");
    $("#devHint").textContent = $("#devModeChk").disabled
      ? "Open the app with ?dev=1 once to unlock this switch."
      : "Click any value on the main screen to edit it. A running task's time stays locked.";
    $("#devJsonRow").hidden = !devMode();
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

  // Dev mode unlock: requires ?dev=1 at least once, then it is a normal toggle.
  $("#devModeChk").onchange = (e) => {
    if (e.target.checked) unlockDev(true);
    else { prefs.devMode = false; savePrefs(); }
    $("#devJsonRow").hidden = !devMode();
    toast(e.target.checked ? "Dev mode on: click any value to edit it." : "Dev mode off.", "info");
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
