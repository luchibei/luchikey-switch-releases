import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

const VIRTUAL_PREFIX = "virtual:luchikey-brand-locale/";
const CORE_VIRTUAL_PREFIX = "virtual:luchikey-brand-core/";
const REST_VIRTUAL_PREFIX = "virtual:luchikey-brand-rest/";
const SHARED_CORE_VIRTUAL_PREFIX = "virtual:luchikey-brand-core-shared/";
const SHARED_REST_VIRTUAL_PREFIX = "virtual:luchikey-brand-rest-shared/";

const RESOLVED_PREFIX = "\0virtual:luchikey-brand-locale/brand-";
const RESOLVED_CORE_PREFIX = "\0virtual:luchikey-brand-locale/brand-core-";
const RESOLVED_REST_PREFIX = "\0virtual:luchikey-brand-locale/brand-rest-";
const RESOLVED_SHARED_CORE_PREFIX =
  "\0virtual:luchikey-brand-locale/brand-core-shared-";
const RESOLVED_SHARED_REST_PREFIX =
  "\0virtual:luchikey-brand-locale/brand-rest-shared-";
const RESOLVED_SUFFIX = ".js";

const SUPPORTED_LOCALES = new Set([
  "zh",
  "zh-TW",
  "en",
  "de",
  "ja",
  "ko",
  "pt-BR",
  "ru",
  "tr",
]);

/**
 * Strictly non-first-screen `luchikey.*` namespaces deferred out of the
 * boot-blocking `brand-core-<locale>` chunk into `brand-rest-<locale>`
 * (loaded asynchronously immediately after first paint).
 *
 * Every namespace listed here is verified to have zero references on the
 * initial render of `main.tsx`, `App`, `LuchiKeyShell`, `HomePage`, and
 * `LoginScreen`. `virtual:luchikey-brand-locale/<lang>` composes core + rest
 * so full-bundle consumers and tests remain 100% lossless with zero duplication.
 */
export const DEFERRED_LUCHIKEY_KEYS = new Set([
  "aboutExtra",
  "accountPage",
  "affiliate",
  "billingLedger",
  "checkinAlert",
  "checkinBoard",
  "checkinPolicy",
  "contactSupport",
  "coupons",
  "deeplinkErrors",
  "extraGroups",
  "invoiceFeeOrder",
  "keyConcurrency",
  "keyEdit",
  "keyRisk",
  "keyTools",
  "keyUsage",
  "loginEmail",
  "lottery",
  "mcp",
  "networkSelfCheck",
  "notify",
  "orders",
  "passkeys",
  "password",
  "pay",
  "pelican",
  "pricing",
  "qqBot",
  "redeemHistory",
  "securityRecords",
  "sessions",
  "shop",
  "shopOrders",
  "statusV2",
  "tickets",
  "twoFactor",
  "usageApi",
  "usageDetail",
  "usageErrors",
  "usageTraffic",
  "walletBreakdown",
  "walletMoney",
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

function splitBrandOverlay(overlay) {
  if (
    !overlay ||
    typeof overlay !== "object" ||
    !overlay.luchikey ||
    typeof overlay.luchikey !== "object"
  ) {
    return { coreOverlay: overlay, restOverlay: {} };
  }
  const coreLuchikey = {};
  const restLuchikey = {};
  let hasRest = false;
  for (const [key, value] of Object.entries(overlay.luchikey)) {
    if (DEFERRED_LUCHIKEY_KEYS.has(key)) {
      restLuchikey[key] = value;
      hasRest = true;
    } else {
      coreLuchikey[key] = value;
    }
  }
  return {
    coreOverlay: { ...overlay, luchikey: coreLuchikey },
    restOverlay: hasRest ? { luchikey: restLuchikey } : {},
  };
}

function buildSharedBuckets(entriesByLocale, jsonGetter, fallbackJson) {
  const counts = new Map();
  for (const entry of entriesByLocale.values()) {
    const json = jsonGetter(entry);
    counts.set(json, (counts.get(json) ?? 0) + 1);
  }
  const keyByJson = new Map();
  const payloads = new Map();
  for (const [json, count] of counts.entries()) {
    if (count < 2) continue;
    const baseKey =
      json === fallbackJson
        ? "fallback"
        : createHash("sha256").update(json).digest("hex").slice(0, 8);
    let key = baseKey;
    let suffix = 1;
    while (payloads.has(key)) {
      key = `${baseKey}-${suffix++}`;
    }
    keyByJson.set(json, key);
    payloads.set(key, json);
  }
  return { keyByJson, payloads };
}

function chunkContainsModule(chunk, predicate) {
  if (chunk.facadeModuleId && predicate(chunk.facadeModuleId)) return true;
  if (Array.isArray(chunk.moduleIds)) {
    return chunk.moduleIds.some(predicate);
  }
  return false;
}

/**
 * Builds per-locale brand overlay chunks dynamically from `src/i18n/brand.ts`
 * (which aggregates `src/i18n/luchikey*.ts` and status message files), splits
 * boot-critical core keys (`brand-core-<lang>`) from secondary-page keys
 * (`brand-rest-<lang>`), and injects build-time `<link rel="modulepreload">`
 * tags for the default `zh` locale + `brand-core-zh` into `index.html` to
 * eliminate the serial startup i18n waterfall (without touching any inline
 * `<script>` tags or `tray-panel.html`).
 */
export function luchikeyBrandLocalePlugin(projectRoot = process.cwd()) {
  const rootDir = path.resolve(projectRoot);
  const srcDir = path.join(rootDir, "src");
  const brandEntry = path.join(srcDir, "i18n", "brand.ts");

  let cached = null;
  let watchedFiles = new Set();
  let resolvedBase = "./";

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

    const fallbackSplit = splitBrandOverlay(NEW_KEYS_ONLY);
    const fallbackCoreJson = JSON.stringify(fallbackSplit.coreOverlay);
    const fallbackRestJson = JSON.stringify(fallbackSplit.restOverlay);

    const rawEntries = new Map();
    for (const locale of SUPPORTED_LOCALES) {
      const overlay = EDITION_MESSAGES[locale] ?? NEW_KEYS_ONLY;
      const { coreOverlay, restOverlay } = splitBrandOverlay(overlay);
      const coreJson = JSON.stringify(coreOverlay);
      const restJson = JSON.stringify(restOverlay);
      const wording = APP_WORDING_BY_LANG[locale];
      rawEntries.set(locale, {
        coreOverlay,
        coreJson,
        restOverlay,
        restJson,
        wording,
      });
    }

    const sharedCore = buildSharedBuckets(
      rawEntries,
      (e) => e.coreJson,
      fallbackCoreJson,
    );
    const sharedRest = buildSharedBuckets(
      rawEntries,
      (e) => e.restJson,
      fallbackRestJson,
    );

    const payloads = new Map();
    for (const [locale, entry] of rawEntries.entries()) {
      payloads.set(locale, {
        coreOverlay: entry.coreOverlay,
        restOverlay: entry.restOverlay,
        wording: entry.wording,
        sharedCoreKey: sharedCore.keyByJson.get(entry.coreJson) ?? null,
        sharedRestKey: sharedRest.keyByJson.get(entry.restJson) ?? null,
      });
    }

    cached = {
      payloads,
      sharedCorePayloads: sharedCore.payloads,
      sharedRestPayloads: sharedRest.payloads,
      watchedFiles,
    };
    return cached;
  }

  return {
    name: "luchikey-brand-locale",
    configResolved(config) {
      resolvedBase = config?.base || "./";
    },
    buildStart() {
      cached = null;
    },
    resolveId(id) {
      if (id.startsWith(SHARED_CORE_VIRTUAL_PREFIX)) {
        const key = id.slice(SHARED_CORE_VIRTUAL_PREFIX.length);
        if (!/^[a-z0-9-]+$/.test(key)) return null;
        return `${RESOLVED_SHARED_CORE_PREFIX}${key}${RESOLVED_SUFFIX}`;
      }
      if (id.startsWith(SHARED_REST_VIRTUAL_PREFIX)) {
        const key = id.slice(SHARED_REST_VIRTUAL_PREFIX.length);
        if (!/^[a-z0-9-]+$/.test(key)) return null;
        return `${RESOLVED_SHARED_REST_PREFIX}${key}${RESOLVED_SUFFIX}`;
      }
      if (id.startsWith(CORE_VIRTUAL_PREFIX)) {
        const locale = id.slice(CORE_VIRTUAL_PREFIX.length);
        if (!SUPPORTED_LOCALES.has(locale)) return null;
        return `${RESOLVED_CORE_PREFIX}${locale}${RESOLVED_SUFFIX}`;
      }
      if (id.startsWith(REST_VIRTUAL_PREFIX)) {
        const locale = id.slice(REST_VIRTUAL_PREFIX.length);
        if (!SUPPORTED_LOCALES.has(locale)) return null;
        return `${RESOLVED_REST_PREFIX}${locale}${RESOLVED_SUFFIX}`;
      }
      if (id.startsWith(VIRTUAL_PREFIX)) {
        const locale = id.slice(VIRTUAL_PREFIX.length);
        if (!SUPPORTED_LOCALES.has(locale)) return null;
        return `${RESOLVED_PREFIX}${locale}${RESOLVED_SUFFIX}`;
      }
      return null;
    },
    async load(id) {
      if (
        id.startsWith(RESOLVED_SHARED_CORE_PREFIX) &&
        id.endsWith(RESOLVED_SUFFIX)
      ) {
        const key = id.slice(
          RESOLVED_SHARED_CORE_PREFIX.length,
          id.length - RESOLVED_SUFFIX.length,
        );
        const { sharedCorePayloads, watchedFiles: files } =
          await loadBrandPayloads();
        for (const file of files) this.addWatchFile(file);
        const overlayJson = sharedCorePayloads.get(key);
        if (!overlayJson) {
          throw new Error(
            `[luchikey-brand-locale] Unknown shared core overlay requested: ${key}`,
          );
        }
        return `export default JSON.parse(${quoteJsonLiteral(overlayJson)});\n`;
      }

      if (
        id.startsWith(RESOLVED_SHARED_REST_PREFIX) &&
        id.endsWith(RESOLVED_SUFFIX)
      ) {
        const key = id.slice(
          RESOLVED_SHARED_REST_PREFIX.length,
          id.length - RESOLVED_SUFFIX.length,
        );
        const { sharedRestPayloads, watchedFiles: files } =
          await loadBrandPayloads();
        for (const file of files) this.addWatchFile(file);
        const overlayJson = sharedRestPayloads.get(key);
        if (!overlayJson) {
          throw new Error(
            `[luchikey-brand-locale] Unknown shared rest overlay requested: ${key}`,
          );
        }
        return `export default JSON.parse(${quoteJsonLiteral(overlayJson)});\n`;
      }

      if (id.startsWith(RESOLVED_CORE_PREFIX) && id.endsWith(RESOLVED_SUFFIX)) {
        const locale = id.slice(
          RESOLVED_CORE_PREFIX.length,
          id.length - RESOLVED_SUFFIX.length,
        );
        const { payloads, watchedFiles: files } = await loadBrandPayloads();
        for (const file of files) this.addWatchFile(file);
        const entry = payloads.get(locale);
        if (!entry) {
          throw new Error(
            `[luchikey-brand-locale] Unknown core locale requested: ${locale}`,
          );
        }
        if (entry.sharedCoreKey) {
          const importLine = `import overlay from ${JSON.stringify(`${SHARED_CORE_VIRTUAL_PREFIX}${entry.sharedCoreKey}`)};\n`;
          if (entry.wording) {
            return `${importLine}export default { overlay, wording: JSON.parse(${escapeJsonForJsString(entry.wording)}) };\n`;
          }
          return `${importLine}export default { overlay };\n`;
        }
        const payload = entry.wording
          ? { overlay: entry.coreOverlay, wording: entry.wording }
          : { overlay: entry.coreOverlay };
        return `export default JSON.parse(${escapeJsonForJsString(payload)});\n`;
      }

      if (id.startsWith(RESOLVED_REST_PREFIX) && id.endsWith(RESOLVED_SUFFIX)) {
        const locale = id.slice(
          RESOLVED_REST_PREFIX.length,
          id.length - RESOLVED_SUFFIX.length,
        );
        const { payloads, watchedFiles: files } = await loadBrandPayloads();
        for (const file of files) this.addWatchFile(file);
        const entry = payloads.get(locale);
        if (!entry) {
          throw new Error(
            `[luchikey-brand-locale] Unknown rest locale requested: ${locale}`,
          );
        }
        if (entry.sharedRestKey) {
          const importLine = `import overlay from ${JSON.stringify(`${SHARED_REST_VIRTUAL_PREFIX}${entry.sharedRestKey}`)};\n`;
          return `${importLine}export default { overlay };\n`;
        }
        return `export default JSON.parse(${escapeJsonForJsString({ overlay: entry.restOverlay })});\n`;
      }

      if (id.startsWith(RESOLVED_PREFIX) && id.endsWith(RESOLVED_SUFFIX)) {
        const locale = id.slice(
          RESOLVED_PREFIX.length,
          id.length - RESOLVED_SUFFIX.length,
        );
        if (!SUPPORTED_LOCALES.has(locale)) {
          throw new Error(
            `[luchikey-brand-locale] Unknown locale requested: ${locale}`,
          );
        }
        const { watchedFiles: files } = await loadBrandPayloads();
        for (const file of files) this.addWatchFile(file);
        const coreSpec = JSON.stringify(`${CORE_VIRTUAL_PREFIX}${locale}`);
        const restSpec = JSON.stringify(`${REST_VIRTUAL_PREFIX}${locale}`);
        return (
          `import core from ${coreSpec};\n` +
          `import rest from ${restSpec};\n` +
          `const mergedOverlay = rest.overlay?.luchikey\n` +
          `  ? { ...core.overlay, luchikey: { ...(core.overlay?.luchikey ?? {}), ...rest.overlay.luchikey } }\n` +
          `  : core.overlay;\n` +
          `export default core.wording ? { overlay: mergedOverlay, wording: core.wording } : { overlay: mergedOverlay };\n`
        );
      }

      return null;
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!ctx?.bundle) return undefined;
        // Inject only into main window index.html, never tray-panel.html
        const isMainHtml = ctx.chunk
          ? ctx.chunk.name === "main"
          : typeof ctx.filename === "string" &&
            /(?:^|[\\/])index\.html$/i.test(ctx.filename);
        if (!isMainHtml) return undefined;

        const defaultLocalePath = path
          .resolve(srcDir, "i18n", "locales", "zh.json")
          .replace(/\\/g, "/")
          .toLowerCase();
        const defaultCoreId = `${RESOLVED_CORE_PREFIX}zh${RESOLVED_SUFFIX}`;
        const defaultFullId = `${RESOLVED_PREFIX}zh${RESOLVED_SUFFIX}`;

        const chunks = Object.values(ctx.bundle).filter(
          (item) => item && item.type === "chunk",
        );

        const seenFiles = new Set();
        const preloadChunks = [];
        const addChunkWithDeps = (chunk) => {
          if (!chunk || seenFiles.has(chunk.fileName)) return;
          seenFiles.add(chunk.fileName);
          preloadChunks.push(chunk);
          if (Array.isArray(chunk.imports)) {
            for (const depFile of chunk.imports) {
              const dep = ctx.bundle[depFile];
              if (dep && dep.type === "chunk") {
                addChunkWithDeps(dep);
              }
            }
          }
        };

        for (const chunk of chunks) {
          if (
            chunkContainsModule(
              chunk,
              (modId) =>
                typeof modId === "string" &&
                modId.replace(/\\/g, "/").toLowerCase() === defaultLocalePath,
            )
          ) {
            addChunkWithDeps(chunk);
          }
        }

        let foundCore = false;
        for (const chunk of chunks) {
          if (chunkContainsModule(chunk, (modId) => modId === defaultCoreId)) {
            addChunkWithDeps(chunk);
            foundCore = true;
          }
        }
        if (!foundCore) {
          for (const chunk of chunks) {
            if (
              chunkContainsModule(chunk, (modId) => modId === defaultFullId)
            ) {
              addChunkWithDeps(chunk);
            }
          }
        }

        const basePrefix = resolvedBase.endsWith("/")
          ? resolvedBase
          : `${resolvedBase}/`;
        const tags = [];
        for (const chunk of preloadChunks) {
          const href = `${basePrefix}${chunk.fileName.replace(/^\/+/, "")}`;
          if (
            html.includes(`href="${href}"`) ||
            html.includes(`href='${href}'`)
          ) {
            continue;
          }
          tags.push({
            tag: "link",
            attrs: {
              rel: "modulepreload",
              crossorigin: true,
              href,
            },
            injectTo: "head",
          });
        }
        return tags.length > 0 ? tags : undefined;
      },
    },
    handleHotUpdate({ file, server }) {
      const resolved = path.resolve(file);
      if (!watchedFiles.has(resolved)) return;
      const prevCoreSharedKeys = cached
        ? [...cached.sharedCorePayloads.keys()]
        : ["fallback"];
      const prevRestSharedKeys = cached
        ? [...cached.sharedRestPayloads.keys()]
        : ["fallback"];
      cached = null;
      const affected = [];
      const invalidateId = (modId) => {
        const mod = server.moduleGraph.getModuleById(modId);
        if (mod) {
          server.moduleGraph.invalidateModule(mod);
          affected.push(mod);
        }
      };
      for (const key of prevCoreSharedKeys) {
        invalidateId(`${RESOLVED_SHARED_CORE_PREFIX}${key}${RESOLVED_SUFFIX}`);
      }
      for (const key of prevRestSharedKeys) {
        invalidateId(`${RESOLVED_SHARED_REST_PREFIX}${key}${RESOLVED_SUFFIX}`);
      }
      for (const locale of SUPPORTED_LOCALES) {
        invalidateId(`${RESOLVED_CORE_PREFIX}${locale}${RESOLVED_SUFFIX}`);
        invalidateId(`${RESOLVED_REST_PREFIX}${locale}${RESOLVED_SUFFIX}`);
        invalidateId(`${RESOLVED_PREFIX}${locale}${RESOLVED_SUFFIX}`);
      }
      if (affected.length > 0) return affected;
    },
  };
}
