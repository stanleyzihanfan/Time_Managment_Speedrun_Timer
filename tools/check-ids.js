// Dev-only: every $("#id") used in js/ must exist in index.html, and report HTML ids nobody uses.
// Run with: node tools/check-ids.js
const fs = require("fs"), path = require("path");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const htmlIds = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

const jsFiles = [];
(function walk(d) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".js")) jsFiles.push(p);
  }
})(path.join(root, "js"));

const used = new Map();
for (const f of jsFiles) {
  const src = fs.readFileSync(f, "utf8");
  for (const m of src.matchAll(/\$\("#([A-Za-z0-9_-]+)"\)|\$\('[^']*#([A-Za-z0-9_-]+)[^']*'\)/g)) {
    const id = m[1] || m[2];
    if (!used.has(id)) used.set(id, new Set());
    used.get(id).add(path.relative(root, f));
  }
  // document.getElementById("x")
  for (const m of src.matchAll(/getElementById\("([A-Za-z0-9_-]+)"\)/g)) {
    if (!used.has(m[1])) used.set(m[1], new Set());
    used.get(m[1]).add(path.relative(root, f));
  }
}

let problems = 0;
// Ids that only exist once a dialog's body has been rendered (analytics builds its panels in JS).
const DYNAMIC = new Set([
  "anSearch", "anChartSel", "anSortSel", "anBack", "anForget", "anForget2", "anPick",
  // dev-mode "add a task to this run" form on a run page (rendered only with ?dev=1)
  "addToRunTask", "addToRunActual", "addToRunEst",
  // the set view's back button, rendered with the header when the dialog is embedded
  "setViewBack",
]);
for (const [id, files] of used) {
  if (!htmlIds.has(id) && !DYNAMIC.has(id)) {
    console.log(`MISSING ELEMENT  #${id}  (used by ${[...files].join(", ")})`);
    problems++;
  }
}

// report unused ids. A control that nothing references is a dead button: this check is what
// would have caught the Analytics button whose only wiring was an export nobody called.
// Headings and other static labels are addressed only by CSS/ARIA; the buttons are the point.
const STATIC = new Set(["anTitle", "devBlock"]);
const unused = [...htmlIds].filter((id) => !used.has(id) && !STATIC.has(id));
if (unused.length) {
  console.log(`UNWIRED html ids: ${unused.join(", ")}  (nothing in js/ references them)`);
  problems++;
}

// sanity: duplicate ids in html
const all = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const dupes = all.filter((id, i) => all.indexOf(id) !== i);
if (dupes.length) { console.log(`DUPLICATE HTML IDS: ${[...new Set(dupes)].join(", ")}`); problems++; }

console.log(`${used.size} ids referenced, ${problems} problem${problems === 1 ? "" : "s"}.`);
process.exit(problems ? 1 : 0);
