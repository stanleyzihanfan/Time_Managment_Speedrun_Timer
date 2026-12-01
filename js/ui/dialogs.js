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
    /*
     * Close first, then resolve. Resolving first let the caller's next `await` run while the
     * dialog was still open, so a follow-up askText re-used the same element and its
     * showModal() landed under the old close() - which then resolved the *new* promise as null.
     * One shared dialog can only serve one question at a time, so it must be shut before the
     * next one is asked.
     */
    let answered = false;
    /*
     * `close()` fires its close event asynchronously, so the caller's next askText could open
     * this same dialog again before that event landed - and the stale event would then answer
     * the *new* question with null. Resolving only after the element is really closed keeps one
     * question per open, which is what a shared dialog can actually support.
     */
    const done = (v) => {
      if (answered) return;
      answered = true;
      if (!dlg.open) { res(v); return; }
      dlg.addEventListener("close", () => res(v), { once: true });
      dlg.close();
    };
    $("#textForm").onsubmit = (e) => {
      e.preventDefault();
      const v = inp.value.trim();
      done(v ? v : null);
    };
    $("#textCancel").onclick = () => done(null);
    // A dialog closed from elsewhere (Escape, a step change) still has to answer, not hang.
    dlg.onclose = () => done(null);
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

/*
 * Pick any number of items: a full-width, checkable list.
 *   opts = {
 *     items: [{ id, label, sub, tags, disabled, note, checked }],
 *     selected: [ids] - the starting selection,
 *     ok: "Merge", min: 1, minMsg: "Pick at least one",
 *     confirm: (ids) => string | Promise<string> - asks one more question after OK (e.g. a new name),
 *              returning null cancels and keeps the list open,
 *     extra: (el) => void - appends a form field (or any element) under the list; read it in confirm
 *   }
 * Resolves { ids, ...extraRead } or null when cancelled / aborted.
 */
export function picker(msg, opts = {}) {
  // A picker is often opened from inside another dialog's handler (a task row's menu, a form's OK).
  // showModal() nests correctly, but closing that outer dialog during the same click would close
  // whatever is open - so waiting one hop for the click to finish keeps the two independent.
  return new Promise((res) => setTimeout(() => openPicker(msg, opts, res), 0));
}

function openPicker(msg, opts, res) {
  const { items = [], selected = [], ok = "OK", min = 0, minMsg = "", confirm = null, extra = null, extraRead = null } = opts;
  const dlg = $("#pickDlg");
  if (dlg.open) dlg.close();
  $("#pickMsg").textContent = msg;
  $("#pickOk").textContent = ok;
  const chosen = new Set(selected);
  const list = $("#pickList");
  list.innerHTML = items.map((it) => {
    const on = chosen.has(it.id);
    const tags = it.tags && it.tags.length ? `<span class="pickTags">${it.tags}</span>` : "";
    return `<li><label class="pickRow${it.disabled ? " disabled" : ""}${on ? " on" : ""}" data-id="${it.id}">\n` +
      `<input type="checkbox" value="${it.id}"${on ? " checked" : ""}${it.disabled ? " disabled" : ""}>\n` +
      `<span class="pickText"><span class="pickLabel">${it.label ?? ""}</span>` +
      (it.sub ? `<span class="pickSub muted small">${it.sub}</span>` : "") + tags + `</span>` +
      (it.note ? `<span class="pickNote small muted">${it.note}</span>` : "") + `</label></li>`;
  }).join("") || `<li class="muted">Nothing to pick.</li>`;
  list.style.display = "flex";
  list.classList.add("pickList");

  const extraBox = $("#pickExtra");
  extraBox.innerHTML = "";
  if (extra) extra(extraBox);

  let answered = false;
  const done = (v) => {
    if (answered) return;
    answered = true;
    const finish = () => res(v);
    if (!dlg.open) return finish();
    dlg.addEventListener("close", finish, { once: true });
    dlg.close();
  };
  const read = () => [...list.querySelectorAll("input[type=checkbox]:checked")].map((i) => i.value);
  const readExtra = (box) => (typeof extraRead === "function" ? extraRead(box) || {} : {});

  // Every click re-reads the boxes, so keyboard toggling is handled too.
  const sync = () => {
    for (const row of list.querySelectorAll(".pickRow")) row.classList.toggle("on", row.querySelector("input").checked);
    $("#pickCount").textContent = `${read().length} selected`;
  };
  list.onchange = sync;
  sync();

  $("#pickOk").onclick = async () => {
    const ids = read();
    if (ids.length < min) {
      const box = $("#pickHint");
      box.textContent = minMsg || `Pick at least ${min}.`;
      box.className = "notice error";
      box.hidden = false;
      return;
    }
    if (confirm) {
      $("#pickHint").hidden = true;
      $("#pickOk").disabled = true;
      let answer = null;
      try { answer = await confirm(ids); } catch (e) { answer = null; }
      $("#pickOk").disabled = false;
      if (answer === null || answer === undefined || answer === false) {
        // The follow-up was cancelled: the list stays open so nothing typed is lost.
        if (dlg.open && !answered) $("#pickOk").focus();
        return;
      }
      done({ ids, answer, ...readExtra(extraBox) });
      return;
    }
    done({ ids, ...(readExtra(extraBox) || {}) });
  };
  $("#pickCancel").onclick = () => done(null);
  dlg.onclose = () => done(null);
  dlg.showModal();
  const first = list.querySelector("input:not([disabled])");
  if (first) first.focus({ preventScroll: true });
}
