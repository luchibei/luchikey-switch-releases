#!/usr/bin/env node
// Re-applies the LuchiKey Switch branding to source text that upstream writes as
// "CC Switch" / "~/.cc-switch".
//
//   node luchikey/rebrand.mjs           rewrite files in place
//   node luchikey/rebrand.mjs --check   list files that still need rewriting (exit 1 if any)
//
// Why a script: these strings sit on a few hundred lines that upstream edits all the time.
// After merging a new upstream release, take upstream's side for any conflict on such a
// line and run this again; the result is the same as editing them by hand. The script is
// idempotent.
//
// What it rewrites, line by line:
//   1. the app data directory   `.cc-switch`  ->  `.luchikey-switch`
//      (not `.cc-switch-...` names such as `[model_providers.cc-switch-official]`, which
//      are identifiers recorded in users' Codex sessions)
//   2. the display name         `CC Switch`   ->  `LuchiKey Switch`
//                               `CC-Switch`   ->  `LuchiKey-Switch`
//
// What it leaves alone:
//   - comment-only lines (keeps the diff against upstream small)
//   - the SQL export header (`-- CC Switch SQLite ...`): exports stay interchangeable
//     with upstream, so existing CC Switch users can bring their data over
//   - locale JSON files: `src/i18n/brand.ts` rewrites those strings when they are loaded
//   - identifiers such as `cc-switch.db`, crate and package names, `ccswitch://`

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const checkOnly = process.argv.includes("--check");

/** Directories to walk, with the file extensions rewritten in each. */
const TARGETS = [
  { dir: "src-tauri/src", extensions: [".rs"] },
  { dir: "src-tauri/tests", extensions: [".rs"] },
  { dir: "src", extensions: [".ts", ".tsx", ".html"] },
  { dir: "tests", extensions: [".ts", ".tsx"] },
];

/** Files that define the branding themselves, or must keep upstream's wording. */
const SKIP_FILES = new Set(
  [
    "src-tauri/src/edition.rs",
    "src/config/edition.ts",
    "src/i18n/brand.ts",
    "tests/i18n/brand.test.ts",
  ].map((path) => path.split("/").join(sep)),
);

const SKIP_DIRS = new Set(["node_modules", "target", "dist", "locales"]);

/** A line containing any of these keeps upstream's text. */
const KEEP_LINE_MARKERS = [
  "-- CC Switch SQLite", // SQL export header, see above
  "luchikey-rebrand: keep", // explicit opt-out for a single line
];

const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|<!--)/;

const RULES = [
  [/(?<![\w])\.cc-switch(?![-\w])/g, ".luchikey-switch"],
  [/CC Switch/g, "LuchiKey Switch"],
  [/CC-Switch/g, "LuchiKey-Switch"],
];

function rewriteLine(line) {
  if (COMMENT_LINE.test(line)) return line;
  if (KEEP_LINE_MARKERS.some((marker) => line.includes(marker))) return line;
  let next = line;
  for (const [pattern, replacement] of RULES) {
    next = next.replace(pattern, replacement);
  }
  return next;
}

function* walk(dir, extensions) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stats = statSync(path);
    if (stats.isDirectory()) {
      if (!SKIP_DIRS.has(name)) yield* walk(path, extensions);
    } else if (extensions.some((extension) => name.endsWith(extension))) {
      yield path;
    }
  }
}

let changedFiles = 0;
let changedLines = 0;

for (const { dir, extensions } of TARGETS) {
  for (const path of walk(join(root, dir), extensions)) {
    const rel = relative(root, path);
    if (SKIP_FILES.has(rel)) continue;

    const original = readFileSync(path, "utf8");
    // Keep the file's own line endings: split on "\n" and leave any "\r" in place.
    const lines = original.split("\n");
    let fileChanges = 0;
    const rewritten = lines.map((line) => {
      const next = rewriteLine(line);
      if (next !== line) fileChanges += 1;
      return next;
    });
    if (fileChanges === 0) continue;

    changedFiles += 1;
    changedLines += fileChanges;
    if (checkOnly) {
      console.log(`${rel.split(sep).join("/")}: ${fileChanges} line(s)`);
    } else {
      writeFileSync(path, rewritten.join("\n"));
    }
  }
}

if (checkOnly) {
  if (changedFiles > 0) {
    console.error(
      `\n${changedFiles} file(s), ${changedLines} line(s) still carry upstream branding. Run: node luchikey/rebrand.mjs`,
    );
    process.exit(1);
  }
  console.log("Branding is up to date.");
} else {
  console.log(`Rewrote ${changedLines} line(s) in ${changedFiles} file(s).`);
  if (changedFiles > 0) {
    // The new name is longer, so some lines now exceed the formatters' width.
    console.log(
      "Now run the formatters: `cargo fmt --manifest-path src-tauri/Cargo.toml` and `pnpm format`.",
    );
  }
}
