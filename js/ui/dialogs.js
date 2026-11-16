// Promise-based dialogs (the browser's confirm/alert don't work well in the pop-out window).
import { $ } from "../core/dom.js";

export function ask(msg, ok = "OK", cancel = true) {
  return new Promise((res) => {
    const dlg = $("#askDlg");
    $("#askMsg").textContent = msg;
    $("#askOk").textContent = ok;
    $("#askCancel").hidden = !cancel;
    const done = (v) => { res(v); dlg.close(); };
    $("#askOk").onclick = () => done(true);
    $("#askCancel").onclick = () => done(false);
    dlg.onclose = () => res(false);
    dlg.showModal();
  });
}

/*
 * Three-way choice. buttons: [{ id, label, primary }] -> resolves the chosen id, or null.
 * Used for "save before resetting?" (Save and continue / Don't save / Cancel).
 */
export function choose(msg, buttons) {
  return new Promise((res) => {
    const dlg = $("#chooseDlg");
    const box = $("#chooseBtns");
    $("#chooseMsg").textContent = msg;
    box.innerHTML = "";
    const done = (v) => { res(v); dlg.close(); };
    for (const b of buttons) {
      const el = document.createElement("button");
      el.type = "button";
      el.textContent = b.label;
      if (b.primary) el.className = "primary";
      if (b.danger) el.className = "danger";
      el.onclick = () => done(b.id);
      box.appendChild(el);
    }
    dlg.onclose = () => res(null);
    dlg.showModal();
  });
}

/* Text prompt. Returns the trimmed string, or null when cancelled / empty. */
export function askText(msg, { value = "", placeholder = "", ok = "Save", max = 80 } = {}) {
  return new Promise((res) => {
    const dlg = $("#textDlg");
    $("#textMsg").textContent = msg;
    const inp = $("#textVal");
    inp.value = value;
    inp.placeholder = placeholder;
    inp.maxLength = max;
    $("#textOk").textContent = ok;
    const done = (v) => { res(v); dlg.close(); };
    $("#textForm").onsubmit = (e) => {
      e.preventDefault();
      const v = inp.value.trim();
      done(v ? v : null);
    };
    $("#textCancel").onclick = () => done(null);
    dlg.onclose = () => res(null);
    dlg.showModal();
    inp.focus();
    inp.select();
  });
}

export function askEst() {
  return new Promise((res) => {
    const dlg = $("#estDlg");
    $("#estVal").value = 25;
    $("#estForm").onsubmit = (e) => {
      e.preventDefault();
      const v = parseFloat($("#estVal").value);
      res(isNaN(v) ? null : Math.max(0, v));
      dlg.close();
    };
    $("#estCancel").onclick = () => { res(null); dlg.close(); };
    dlg.onclose = () => res(null);
    dlg.showModal();
    $("#estVal").select();
  });
}
