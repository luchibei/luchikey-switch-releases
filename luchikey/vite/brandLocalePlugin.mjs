import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

const VIRTUAL_PREFIX = "virtual:luchikey-brand-locale/";
const RESOLVED_PREFIX = "\0virtual:luchikey-brand-locale/brand-";
const RESOLVED_SUFFIX = ".js";

const SUPPORTED_LOCALES = new Set([
  "zh",
  "zh-TW",
  "en",
  "de",
  "ja",
  "ko",
  "ru",
  "tr",
]);

function loadEsbuild(projectRoot) {
  const req = createRequire(path.join(projectRoot, "package.json"));
  const viteDir = path.dirname(req.resolve("vite"));
  const esbuildPath = req.resolve("esbuild", { paths: [viteDir] });
  return req(esbuildPath);
}

function escapeJsonForJsString(value) {
  return JSON.stringify(JSON.stringify(value))
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Builds per-locale brand overlay chunks dynamically from `src/i18n/brand.ts`
 * (which aggregates `src/i18n/luchikey*.ts` and status message files).
 *
 * Emits `export default JSON.parse("...")` per requested locale so:
 * - Any edit to `src/i18n/luchikey*.ts` automatically flows into the split chunks;
 * - Booting in `zh` never downloads or parses `zh-TW` or `en` brand dictionaries;
 * - `src/i18n/brand.ts` remains 100% intact for Vitest tests.
 */
export function luchikeyBrandLocalePlugin(projectRoot = process.cwd()) {
  const rootDir = path.resolve(projectRoot);
  const srcDir = path.join(rootDir, "src");
  const brandEntry = path.join(srcDir, "i18n", "brand.ts");

  let cached = null;
  let watchedFiles = new Set();

  async function loadBrandPayloads() {
    if (cached) return cached;

    const esbuild = loadEsbuild(rootDir);
    const result = await esbuild.build({
      entryPoints: [brandEntry],
      bundle: true,
      write: false,
      format: "cjs",
      platform: "node",
      target: "node20",
      metafile: true,
      alias: {
        "@": srcDir,
      },
      absWorkingDir: rootDir,
      logLevel: "silent",
    });

    const outputFile = result.outputFiles?.[0];
    if (!outputFile) {
      throw new Error(
        "[luchikey-brand-locale] esbuild produced no output for src/i18n/brand.ts",
      );
    }

    const nextWatched = new Set();
    if (result.metafile?.inputs) {
      for (const inputPath of Object.keys(result.metafile.inputs)) {
        nextWatched.add(path.resolve(rootDir, inputPath));
      }
    }
    watchedFiles = nextWatched;

    const moduleObj = { exports: {} };
    const localRequire = createRequire(brandEntry);
    const wrapper = vm.runInThisContext(
      `(function(exports, require, module, __filename, __dirname) {\n${outputFile.text}\n})`,
      { filename: brandEntry },
    );
    wrapper(
      moduleObj.exports,
      localRequire,
      moduleObj,
      brandEntry,
      path.dirname(brandEntry),
    );

    const { EDITION_MESSAGES, APP_WORDING_BY_LANG, NEW_KEYS_ONLY } =
      moduleObj.exports;
    if (!EDITION_MESSAGES || !APP_WORDING_BY_LANG || !NEW_KEYS_ONLY) {
      throw new Error(
        "[luchikey-brand-locale] src/i18n/brand.ts is missing expected exports",
      );
    }

    const payloads = new Map();
    for (const locale of SUPPORTED_LOCALES) {
      const overlay = EDITION_MESSAGES[locale] ?? NEW_KEYS_ONLY;
      const wording = APP_WORDING_BY_LANG[locale];
      payloads.set(locale, wording ? { overlay, wording } : { overlay });
    }

    cached = { payloads, watchedFiles };
    return cached;
  }

  return {
    name: "luchikey-brand-locale",
    buildStart() {
      cached = null;
    },
    resolveId(id) {
      if (!id.startsWith(VIRTUAL_PREFIX)) return null;
      const locale = id.slice(VIRTUAL_PREFIX.length);
      if (!SUPPORTED_LOCALES.has(locale)) return null;
      return `${RESOLVED_PREFIX}${locale}${RESOLVED_SUFFIX}`;
    },
    async load(id) {
      if (!id.startsWith(RESOLVED_PREFIX) || !id.endsWith(RESOLVED_SUFFIX)) {
        return null;
      }
      const locale = id.slice(
        RESOLVED_PREFIX.length,
        id.length - RESOLVED_SUFFIX.length,
      );
      const { payloads, watchedFiles: files } = await loadBrandPayloads();
      for (const file of files) {
        this.addWatchFile(file);
      }
      const payload = payloads.get(locale);
      if (!payload) {
        throw new Error(
          `[luchikey-brand-locale] Unknown locale requested: ${locale}`,
        );
      }
      return `export default JSON.parse(${escapeJsonForJsString(payload)});\n`;
    },
    handleHotUpdate({ file, server }) {
      const resolved = path.resolve(file);
      if (!watchedFiles.has(resolved)) return;
      cached = null;
      const affected = [];
      for (const locale of SUPPORTED_LOCALES) {
        const mod = server.moduleGraph.getModuleById(
          `${RESOLVED_PREFIX}${locale}${RESOLVED_SUFFIX}`,
        );
        if (mod) {
          server.moduleGraph.invalidateModule(mod);
          affected.push(mod);
        }
      }
      if (affected.length > 0) return affected;
    },
  };
}
