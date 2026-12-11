/*
 * A reusable tag editor for dialogs that are built in JS (library sets, the analytics task merge).
 * It is the same widget as the one inside the task dialog: the markup, the add/remove logic and
 * the "existing tags" suggestions all come from tagEditorParts() in features/tags.js, so the two
 * cannot drift apart. Only the state is per instance.
 *
 * Returns { el, get, set }. `el` is a <div class="tagEditor"> to drop into a dialog body; `get()`
 * gives the current tag list (a tag typed but not confirmed is included); `suggest` is pooled
 * from every task and every library set, so a tag that exists anywhere can be picked in one click.
 */
import { tagEditorParts } from "../features/tags.js";
import { TAG_COLORS } from "../core/constants.js";
import { tagKey, cleanTag } from "../core/tagdata.js";

export function tagsInUse(tasks = [], libraryEntries = []) {
  const map = new Map();
  const add = (g) => {
    const c = cleanTag(g);
    if (!c) return;
    const k = tagKey(c);
    const e = map.get(k);
    if (e) e.count++; else map.set(k, { key: k, color: c.color, name: c.name, count: 1 });
  };
  for (const t of tasks || []) for (const g of t.tags || []) add(g);
  for (const entry of libraryEntries || []) {
    for (const g of entry.tags || []) add(g);
    for (const bp of entry.tasks || []) for (const g of bp.tags || []) add(g);
  }
  const order = TAG_COLORS.map((c) => c.id);
  return [...map.values()].sort((a, b) => order.indexOf(a.color) - order.indexOf(b.color) || a.name.localeCompare(b.name));
}

/* The editor as markup rather than an element, for dialogs that index.html already declares. */
export function buildTagEditor(root, { tags = [], suggest = () => [], label = "Tags", onChange = () => {} } = {}) {
  const parts = tagEditorParts({ suggest, onChange });
  root.innerHTML = parts.html;
  const head = [...root.children].find((c) => c.classList.contains("label"));
  if (head) head.textContent = label;
  parts.wire(root);
  parts.set(root, tags);
  return {
    el: root,
    get: () => parts.get(),
    set: (list) => parts.set(root, list),
    repaint: () => parts.repaint(root),
  };
}

export function makeTagEditor({ tags = [], suggest = () => [], label = "Tags", onChange = () => {} } = {}) {
  const root = document.createElement("div");
  root.className = "tagEditor";
  return buildTagEditor(root, { tags, suggest, label, onChange });
}
