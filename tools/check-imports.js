// Dev-only: report missing imports and circular imports across js/**/*.js.
// Run with: node tools/check-imports.js
const fs = require("fs"), path = require("path");

const root = path.resolve(__dirname, "..");
const files = [];
(function walk(d) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".js")) files.push(p);
  }
})(path.join(root, "js"));

const graph = {};
let problems = 0;
for (const f of files) {
  const src = fs.readFileSync(f, "utf8");
  const rel = path.relative(root, f);
  const deps = [...src.matchAll(/from\s+["'](\.[^"']+)["']/g)].map((m) => path.resolve(path.dirname(f), m[1]));
  // dynamic imports count too, but they are allowed to close cycles
  const dyn = [...src.matchAll(/import\(\s*["'](\.[^"']+)["']\s*\)/g)].map((m) => path.resolve(path.dirname(f), m[1]));
  graph[f] = deps;
  for (const d of [...deps, ...dyn]) {
    if (!fs.existsSync(d)) { console.log(`MISSING  ${rel} -> ${path.relative(root, d)}`); problems++; }
  }
}

// Namespace imports (`import * as runs from "..."`) are not checked by the path test above: a
// missing member is undefined at runtime and only blows up when that line finally runs. Collect
// each module's exports and flag `ns.member` uses the module never exports. This is what would
// have caught `runs.cleanRun` (cleanRun was never exported, so sync's adoptRunDoc threw).
const exportsOf = (file) => {
  const src = fs.readFileSync(file, "utf8");
  const names = new Set();
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(",")) {
      const t = part.trim();
      if (t) names.add((t.split(/\s+as\s+/).pop() || t).trim());
    }
  }
  if (/^export\s+default\b/m.test(src)) names.add("default");
  return names;
};
const exportCache = {};
for (const f of files) {
  const src = fs.readFileSync(f, "utf8");
  const rel = path.relative(root, f);
  for (const m of src.matchAll(/import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+["'](\.[^"']+)["']/g)) {
    const ns = m[1];
    const target = path.resolve(path.dirname(f), m[2]);
    if (!fs.existsSync(target)) continue; // already reported above
    const known = (exportCache[target] ||= exportsOf(target));
    // Only the FIRST member after the namespace is the export being read: in `runs.store.runs.map`
    // the chain starts at `store`; `findIndex`/`map` are called on whatever `store` returns. Anchor
    // each scan on the namespace name followed by a separator (not a member-access `.`), so the
    // import line's own `runs` is not mistaken for a use.
    const useRe = new RegExp(`(?<![\\w$.])${ns.replace(/\$/g, "\\$")}\\s*\\.([A-Za-z_$][\\w$]*)`, "g");
    const seen = new Set();
    // Skip import/export statements wholesale: their module paths are dot-separated file specs
    // (`"../core/runs.js"`), not member reads.
    const isStatement = (i) => /^(?:import|export)\b/.test(src.slice(src.lastIndexOf("\n", i) + 1, i).trimStart());
    for (const u of src.matchAll(useRe)) {
      if (isStatement(u.index)) continue;
      const member = u[1];
      if (known.has(member) || seen.has(member)) continue;
      seen.add(member);
      const line = src.slice(0, u.index).split("\n").length;
      console.log(`NO EXPORT  ${rel}:${line}  ${ns}.${member} is not exported by ${path.relative(root, target)}`);
      problems++;
    }
  }
}

const color = {};
const stack = [];
function dfs(n) {
  if (color[n] === 1) {
    const i = stack.indexOf(n);
    const chain = [...stack.slice(i), n].map((p) => path.relative(root, p)).join(" -> ");
    console.log(`CYCLE    ${chain}`);
    problems++;
    return;
  }
  if (color[n] === 2) return;
  color[n] = 1;
  stack.push(n);
  for (const d of graph[n] || []) dfs(d);
  stack.pop();
  color[n] = 2;
}
for (const f of files) dfs(f);

console.log(`${files.length} modules checked, ${problems} problem${problems === 1 ? "" : "s"}.`);
process.exit(problems ? 1 : 0);
