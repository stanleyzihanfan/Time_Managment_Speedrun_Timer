// Tags: chip rendering, the tag editor in the task dialog, and a list of tags in use.
import { $ } from "../core/dom.js";
import { state } from "../core/state.js";
import { TAG_COLORS, MAX_TAG_NAME } from "../core/constants.js";
import { tagKey, tagLabel, cleanTag } from "../core/tagdata.js";
import { esc } from "../core/util.js";

/*
 * Returns HTML for one tag.
 * options: as "button" (clickable chip), on (pressed state), removable (adds an x),
 *          alwaysLabel (show the text even if the tag has no name)
 */
export function tagChip(tag, o = {}) {
  const named = !!tag.name;
  const label = esc(tagLabel(tag));
  const showText = named || o.alwaysLabel;
  const text = showText ? `<span class="tname">${label}</span>` : `<span class="sr">${label}</span>`;
  const cls = `tag c-${tag.color}` + (showText ? "" : " bare") + (o.on ? " on" : "");
  const key = esc(tagKey(tag));
  if (o.as === "button") {
    const pressed = o.on === undefined ? "" : ` aria-pressed="${!!o.on}"`;
    return `<button type="button" class="${cls}" data-key="${key}"${pressed} title="${label}"><i class="dot"></i>${text}</button>`;
  }
  const rm = o.removable ? `<button type="button" class="x" data-rm="${key}" aria-label="Remove tag ${label}">×</button>` : "";
  return `<span class="${cls}" title="${label}"><i class="dot"></i>${text}${rm}</span>`;
}

/* Every distinct tag used by any task, ordered by color then name. */
export function allTagsInUse() {
  const map = new Map();
  for (const t of state.tasks) {
    for (const g of t.tags || []) {
      const k = tagKey(g);
      const e = map.get(k);
      if (e) e.count++; else map.set(k, { ...g, key: k, count: 1 });
    }
  }
  const order = TAG_COLORS.map((c) => c.id);
  return [...map.values()].sort((a, b) => order.indexOf(a.color) - order.indexOf(b.color) || a.name.localeCompare(b.name));
}

/*
 * Everything a tag editor needs, as one closure over one draft list: the markup inside
 * <div class="tagEditor">, plus add/remove and the "existing tags" suggestions. Shared by the
 * task dialog (initTagEditor) and the JS-built dialogs (ui/tagEditor.js), so the two cannot drift.
 */
export function tagEditorParts({ onChange = () => {}, suggest = () => allTagsInUse() } = {}) {
  let draft = [];
  let pick = "blue";
  const html =
    `<span class="label">Tags</span>\n` +
    `<div class="tagList tags"></div>\n` +
    `<div class="tagSwatches swatches" role="group" aria-label="Tag color"></div>\n` +
    `<div class="tagAddRow">\n` +
    `  <input class="tagName" placeholder="Tag name (optional)" aria-label="Tag name (optional)" autocomplete="off" maxlength="${MAX_TAG_NAME}">\n` +
    `  <button type="button" class="tagAdd">Add tag</button>\n` +
    `</div>\n` +
    `<div class="tagSuggestBox" hidden><span class="label">Existing tags (click to add)</span><div class="tagSuggest tags"></div></div>`;

  function paint(root) {
    root.querySelector(".tagList").innerHTML = draft.length
      ? draft.map((g) => tagChip(g, { removable: true, alwaysLabel: true })).join("")
      : '<span class="muted">No tags yet</span>';
    const have = new Set(draft.map(tagKey));
    const rest = suggest().filter((g) => !have.has(g.key !== undefined ? g.key : tagKey(g)));
    root.querySelector(".tagSuggestBox").hidden = rest.length === 0;
    root.querySelector(".tagSuggest").innerHTML = rest.map((g) => tagChip(g, { as: "button", alwaysLabel: true })).join("");
  }

  function add(root) {
    const inp = root.querySelector(".tagName");
    const tag = cleanTag({ color: pick, name: inp.value });
    if (!tag) return;
    if (!draft.some((g) => tagKey(g) === tagKey(tag))) draft.push(tag);
    inp.value = "";
    paint(root);
    onChange(draft.map((g) => ({ ...g })));
  }

  /* Wire the markup once it is in the document (inside a dialog body or a JS-built form). */
  function wire(root) {
    const sw = root.querySelector(".tagSwatches");
    sw.innerHTML = TAG_COLORS.map((c) =>
      `<button type="button" class="swatch c-${c.id}" data-color="${c.id}" aria-pressed="${c.id === pick}" aria-label="${c.label}" title="${c.label}"></button>`
    ).join("");
    sw.addEventListener("click", (e) => {
      const b = e.target.closest("[data-color]");
      if (!b) return;
      pick = b.dataset.color;
      for (const s of sw.querySelectorAll(".swatch")) s.setAttribute("aria-pressed", String(s.dataset.color === pick));
    });
    root.querySelector(".tagAdd").addEventListener("click", () => add(root));
    root.querySelector(".tagName").addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); add(root); }
    });
    root.querySelector(".tagList").addEventListener("click", (e) => {
      const b = e.target.closest("[data-rm]");
      if (!b) return;
      draft = draft.filter((g) => tagKey(g) !== b.dataset.rm);
      paint(root);
      onChange(draft.map((g) => ({ ...g })));
    });
    root.querySelector(".tagSuggest").addEventListener("click", (e) => {
      const b = e.target.closest("[data-key]");
      if (!b) return;
      const g = suggest().find((x) => (x.key !== undefined ? x.key : tagKey(x)) === b.dataset.key);
      if (g && !draft.some((d) => tagKey(d) === tagKey(g))) draft.push({ color: g.color, name: g.name });
      paint(root);
      onChange(draft.map((g) => ({ ...g })));
    });
  }

  return {
    html,
    wire,
    set(root, list) {
      draft = (list || []).map((g) => ({ ...g }));
      pick = "blue";
      if (root) { root.querySelector(".tagName").value = ""; paint(root); }
    },
    /* A tag typed but not confirmed is still meant to be there: flush it before reading. */
    flush(root) { if (root && root.querySelector(".tagName").value.trim()) add(root); },
    get() { return draft.map((g) => ({ ...g })); },
    repaint(root) { if (root) paint(root); },
  };
}

/* ---------- Editor (inside the task dialog) ---------- */
const taskEditor = tagEditorParts();

const editorRoot = () => $("#taskDlg .tagEditor");

export function setDraftTags(list) {
  taskEditor.set(editorRoot(), list);
}

export const getDraftTags = () => taskEditor.get();

/* If the user typed a tag name but didn't press "Add tag" before saving, add it for them. */
export function flushPendingTag() {
  taskEditor.flush(editorRoot());
}

export function initTagEditor() {
  const root = $("#taskForm .tagEditor") || $("#taskDlg .tagEditor");
  root.innerHTML = taskEditor.html;
  // The heading inside the task dialog reads "Tags"; a set's editor says "Set tags".
  root.querySelector(".label").textContent = "Tags";
  taskEditor.wire(root);
}
