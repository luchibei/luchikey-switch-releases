import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

const VIRTUAL_PREFIX = "virtual:luchikey-brand-locale/";
const SHARED_VIRTUAL_PREFIX = "virtual:luchikey-brand-locale-shared/";
const RESOLVED_PREFIX = "\0virtual:luchikey-brand-locale/brand-";
const RESOLVED_SHARED_PREFIX = "\0virtual:luchikey-brand-locale/brand-shared-";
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

function quoteJsonLiteral(jsonText) {
  return JSON.stringify(jsonText)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeJsonForJsString(value) {
  return quoteJsonLiteral(JSON.stringify(value));
}

/**
 * Builds per-locale brand overlay chunks dynamically from `src/i18n/brand.ts`
 * (which aggregates `src/i18n/luchikey*.ts` and status message files).
 *
 * Emits `export default JSON.parse("...")` per requested locale, and extracts
 * any overlay payload shared by multiple locales (e.g. `NEW_KEYS_ONLY` for
 * `de`/`ja`/`ko`/`ru`/`tr`) into a single shared virtual chunk so:
 * - Any edit to `src/i18n/luchikey*.ts` automatically flows into the split chunks;
 * - Booting in `zh`, `zh-TW`, or `en` never downloads or parses other brand dictionaries;
 * - Fallback locales (`de`/`ja`/`ko`/`ru`/`tr`) share one overlay chunk instead of
 *   duplicating ~250 KB five times;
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

    const fallbackOverlayJson = JSON.stringify(NEW_KEYS_ONLY);
    const rawEntries = new Map();
    const overlayCounts = new Map();
    for (const locale of SUPPORTED_LOCALES) {
      const overlay = EDITION_MESSAGES[locale] ?? NEW_KEYS_ONLY;
      const overlayJson = JSON.stringify(overlay);
      const wording = APP_WORDING_BY_LANG[locale];
      rawEntries.set(locale, { overlay, overlayJson, wording });
      overlayCounts.set(overlayJson, (overlayCounts.get(overlayJson) ?? 0) + 1);
    }

    const sharedKeyByJson = new Map();
    const sharedPayloads = new Map();
    for (const [overlayJson, count] of overlayCounts.entries()) {
      if (count < 2) continue;
      const baseKey =
        overlayJson === fallbackOverlayJson
          ? "fallback"
          : createHash("sha256").update(overlayJson).digest("hex").slice(0, 8);
      let key = baseKey;
      let suffix = 1;
      while (sharedPayloads.has(key)) {
        key = `${baseKey}-${suffix++}`;
      }
      sharedKeyByJson.set(overlayJson, key);
      sharedPayloads.set(key, overlayJson);
    }

    const payloads = new Map();
    for (const [locale, entry] of rawEntries.entries()) {
      const sharedKey = sharedKeyByJson.get(entry.overlayJson) ?? null;
      payloads.set(locale, {
        overlay: entry.overlay,
        wording: entry.wording,
        sharedKey,
      });
    }

    cached = { payloads, sharedPayloads, watchedFiles };
    return cached;
  }

  return {
    name: "luchikey-brand-locale",
    buildStart() {
      cached = null;
    },
    resolveId(id) {
      if (id.startsWith(SHARED_VIRTUAL_PREFIX)) {
        const key = id.slice(SHARED_VIRTUAL_PREFIX.length);
        if (!/^[a-z0-9-]+$/.test(key)) return null;
        return `${RESOLVED_SHARED_PREFIX}${key}${RESOLVED_SUFFIX}`;
      }
      if (!id.startsWith(VIRTUAL_PREFIX)) return null;
      const locale = id.slice(VIRTUAL_PREFIX.length);
      if (!SUPPORTED_LOCALES.has(locale)) return null;
      return `${RESOLVED_PREFIX}${locale}${RESOLVED_SUFFIX}`;
    },
    async load(id) {
      if (id.startsWith(RESOLVED_SHARED_PREFIX) && id.endsWith(RESOLVED_SUFFIX)) {
        const key = id.slice(
          RESOLVED_SHARED_PREFIX.length,
          id.length - RESOLVED_SUFFIX.length,
        );
        const { sharedPayloads, watchedFiles: files } = await loadBrandPayloads();
        for (const file of files) {
          this.addWatchFile(file);
        }
        const overlayJson = sharedPayloads.get(key);
        if (!overlayJson) {
          throw new Error(
            `[luchikey-brand-locale] Unknown shared overlay requested: ${key}`,
          );
        }
        return `export default JSON.parse(${quoteJsonLiteral(overlayJson)});\n`;
      }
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
      const entry = payloads.get(locale);
      if (!entry) {
        throw new Error(
          `[luchikey-brand-locale] Unknown locale requested: ${locale}`,
        );
      }
      if (entry.sharedKey) {
        const importLine = `import overlay from ${JSON.stringify(`${SHARED_VIRTUAL_PREFIX}${entry.sharedKey}`)};\n`;
        if (entry.wording) {
          return `${importLine}export default { overlay, wording: JSON.parse(${escapeJsonForJsString(entry.wording)}) };\n`;
        }
        return `${importLine}export default { overlay };\n`;
      }
      const payload = entry.wording
        ? { overlay: entry.overlay, wording: entry.wording }
        : { overlay: entry.overlay };
      return `export default JSON.parse(${escapeJsonForJsString(payload)});\n`;
    },
    handleHotUpdate({ file, server }) {
      const resolved = path.resolve(file);
      if (!watchedFiles.has(resolved)) return;
      const prevSharedKeys = cached ? [...cached.sharedPayloads.keys()] : ["fallback"];
      cached = null;
      const affected = [];
      for (const key of prevSharedKeys) {
        const mod = server.moduleGraph.getModuleById(
          `${RESOLVED_SHARED_PREFIX}${key}${RESOLVED_SUFFIX}`,
        );
        if (mod) {
          server.moduleGraph.invalidateModule(mod);
          affected.push(mod);
        }
      }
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
