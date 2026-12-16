import fs from "node:fs";
import path from "node:path";

const distDir = path.resolve(process.argv[2] ?? "dist");
const assetsDir = path.join(distDir, "assets");

if (!fs.existsSync(assetsDir)) {
  console.error(`Missing assets dir: ${assetsDir}`);
  process.exit(1);
}

const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
const importGraph = new Map();
const staticImportRe =
  /(?:^|\n)\s*import\s+(?:[^"'\n;]*?\bfrom\s+)?["']\.\/([^"']+\.js)["']/g;

for (const file of jsFiles) {
  const code = fs.readFileSync(path.join(assetsDir, file), "utf8");
  const deps = new Set();
  for (const match of code.matchAll(staticImportRe)) {
    deps.add(match[1]);
  }
  importGraph.set(file, [...deps]);
}

const commonjsChunks = jsFiles.filter((f) => f.startsWith("vendor-commonjs-"));
if (commonjsChunks.length === 0) {
  console.error("Missing vendor-commonjs-*.js chunk");
  process.exit(1);
}
for (const cj of commonjsChunks) {
  const deps = importGraph.get(cj) ?? [];
  if (deps.length > 0) {
    console.error(`vendor-commonjs chunk ${cj} must be a leaf, but imports: ${deps.join(", ")}`);
    process.exit(1);
  }
}

const reactChunks = jsFiles.filter((f) => f.startsWith("vendor-react-"));
if (reactChunks.length === 0) {
  console.error("Missing vendor-react-*.js chunk");
  process.exit(1);
}
for (const rc of reactChunks) {
  const badDeps = (importGraph.get(rc) ?? []).filter(
    (dep) => !dep.startsWith("vendor-commonjs-"),
  );
  if (badDeps.length > 0) {
    console.error(
      `vendor-react chunk ${rc} has forbidden static imports: ${badDeps.join(", ")}`,
    );
    process.exit(1);
  }
}

const state = new Map();
const stack = [];
function dfs(node) {
  state.set(node, 1);
  stack.push(node);
  for (const next of importGraph.get(node) ?? []) {
    const s = state.get(next) ?? 0;
    if (s === 1) {
      const idx = stack.indexOf(next);
      const cycle = [...stack.slice(idx), next];
      if (cycle.some((c) => c.startsWith("vendor-"))) {
        console.error(`Vendor static import cycle detected: ${cycle.join(" -> ")}`);
        process.exit(1);
      }
    } else if (s === 0 && importGraph.has(next)) {
      dfs(next);
    }
  }
  stack.pop();
  state.set(node, 2);
}
for (const file of jsFiles) {
  if ((state.get(file) ?? 0) === 0) dfs(file);
}

for (const htmlName of ["index.html", "tray-panel.html"]) {
  const htmlPath = path.join(distDir, htmlName);
  if (!fs.existsSync(htmlPath)) {
    console.error(`Missing HTML entry: ${htmlPath}`);
    process.exit(1);
  }
  const html = fs.readFileSync(htmlPath, "utf8");
  if (!html.includes('<div id="root">')) {
    console.error(`${htmlName} missing <div id="root">`);
    process.exit(1);
  }
  const scripts = [...html.matchAll(/<script\b[^>]*type="module"[^>]*src="\.\/assets\/([^"]+)"/g)];
  if (scripts.length === 0) {
    console.error(`${htmlName} missing module script entry`);
    process.exit(1);
  }
  for (const s of scripts) {
    if (!fs.existsSync(path.join(assetsDir, s[1]))) {
      console.error(`${htmlName} references missing asset: ${s[1]}`);
      process.exit(1);
    }
  }
}

console.log(
  `BUNDLE_CHUNKS_OK chunks=${jsFiles.length} react=${reactChunks[0]} commonjs=${commonjsChunks[0]}`,
);
