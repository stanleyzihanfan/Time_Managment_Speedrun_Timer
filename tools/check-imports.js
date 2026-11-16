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
