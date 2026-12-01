// Old name -> current name, so a rename never has to rewrite points that were already recorded.
//
// A recorded point is a fact: it says "on this date, a task spelled X took 4:12". Rewriting it to
// the new spelling would make history lie about what it was called, and worse, two different tasks
// renamed into the same name would silently merge. So renames are recorded here instead:
// analytics asks groupKey(name) and gets back the one identity the series should pool under.
//
// A chain (A->B, B->C) always resolves straight to the live leaf (C), and `next` never points at
// itself, so a cycle cannot exist as long as setAlias() refuses to point a name at its own
// descendant.
import { ALIAS_KEY } from "./constants.js";
import { nameKey } from "./names.js";

/* store.next: nameKey(old spelling) -> nameKey(current spelling).
   store.label: nameKey(group) -> the spelling to show for that group, even when every point still
   carries an older spelling (renaming a task does not rewrite its history, so without this the
   series would keep the old name until the next reset). Kept in one object so the dev JSON
   editor's "replace the whole object" path still works. */
export const store = { next: {}, label: {} };

const listeners = [];
export function onAliasesChange(fn) { listeners.push(fn); }
function changed() { for (const fn of listeners) fn(); }

export function loadAliases() {
  try {
    const raw = JSON.parse(localStorage.getItem(ALIAS_KEY));
    if (raw && raw.next && typeof raw.next === "object") {
      store.next = {};
      store.label = {};
      for (const [k, v] of Object.entries(raw.next)) {
        const from = nameKey(k), to = nameKey(v);
        if (from && to && from !== to) store.next[from] = to;
      }
      if (raw.label && typeof raw.label === "object") {
        for (const [k, v] of Object.entries(raw.label)) {
          const key = nameKey(k);
          if (key && v) store.label[key] = String(v).slice(0, 80);
        }
      }
    }
  } catch {}
  return store;
}

export function persistAliases() {
  try {
    localStorage.setItem(ALIAS_KEY, JSON.stringify(store));
  } catch (e) {
    console.warn("Could not save name aliases", e);
    return false;
  }
  return true;
}

/* The key this name belongs to. Walks the chain (bounded, in case of corrupt data). */
export function groupKey(name) {
  let k = nameKey(name);
  for (let i = 0; i < 16; i++) {
    const next = store.next[k];
    if (!next || next === k) break;
    k = next;
  }
  return k;
}

/* Every spelling that pools into `key` (the key itself included), e.g. for "join these". */
export function spellingsOf(key) {
  const k = nameKey(key);
  const out = new Set([k]);
  for (const from of Object.keys(store.next)) if (groupKey(from) === k) out.add(from);
  return [...out];
}

/*
 * Record that everything recorded as `oldName` now belongs to `newName`.
 * Returns the number of names re-pointed (0 when the rename needs no alias at all).
 */
export function setAlias(oldName, newName) {
  const from = nameKey(oldName), to = nameKey(newName);
  if (!from || !to || from === to) return 0;
  if (groupKey(from) === to) return 0;            // already pooled under the new name
  // Refuse to make a cycle: the new name's own group must not resolve back through `from`.
  if (groupKey(to) === from) return 0;
  let n = 0;
  // Anything that used to pool into `from` now pools into `to`.
  for (const k of Object.keys(store.next)) {
    if (groupKey(k) === from || k === from) {
      if (store.next[k] !== to) { store.next[k] = to; n++; }
    }
  }
  if (store.next[from] !== to) { store.next[from] = to; n++; }
  // A redirect that now points at itself is noise.
  for (const k of Object.keys(store.next)) if (k === store.next[k]) delete store.next[k];
  // The series is called what the task is called now, even before any new point is recorded.
  if (store.label[to] !== String(newName).trim().slice(0, 80)) store.label[to] = String(newName).trim().slice(0, 80);
  if (n) { persistAliases(); changed(); }
  return n;
}

/* Drop the alias for a name (used when the user splits a series apart again). */
export function clearAlias(oldName) {
  const from = nameKey(oldName);
  if (!(from in store.next)) return false;
  delete store.next[from];
  persistAliases();
  changed();
  return true;
}

export function resetAliases() {
  store.next = {};
  store.label = {};
  persistAliases();
  changed();
}

/* How a series should be labelled: the rename's spelling if one was recorded, else the given one. */
export function labelFor(key, fallback) {
  const k = nameKey(key);
  return store.label[k] || fallback;
}

export const aliasesState = () => ({ next: store.next, label: store.label });
