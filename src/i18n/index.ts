import i18n, { type BackendModule, type ResourceKey } from "i18next";
import { initReactI18next } from "react-i18next";
import { applyBrandOverlay, type BrandLocalePayload } from "./brandCore";
import { registerLocaleLoader } from "./localeLoaderRegistry";
import {
  isLanguage,
  languageFromLocale,
  syncDocumentLanguage,
  type Language,
} from "./languages";
import { reportFrontendError } from "@/lib/frontendLogger";

const LOCALE_LOADERS: Record<
  Language,
  () => Promise<{ default: ResourceKey }>
> = {
  de: () => import("./locales/de.json"),
  en: () => import("./locales/en.json"),
  ja: () => import("./locales/ja.json"),
  ko: () => import("./locales/ko.json"),
  "pt-BR": () => import("./locales/pt-BR.json"),
  ru: () => import("./locales/ru.json"),
  tr: () => import("./locales/tr.json"),
  zh: () => import("./locales/zh.json"),
  "zh-TW": () => import("./locales/zh-TW.json"),
};

/** 完整品牌词典虚拟模块（由 luchikeyBrandLocalePlugin 组合 core + rest，用于切语言与延迟回退）。 */
const BRAND_LOCALE_LOADERS: Record<
  Language,
  () => Promise<{ default: BrandLocalePayload }>
> = {
  de: () => import("virtual:luchikey-brand-locale/de"),
  en: () => import("virtual:luchikey-brand-locale/en"),
  ja: () => import("virtual:luchikey-brand-locale/ja"),
  ko: () => import("virtual:luchikey-brand-locale/ko"),
  "pt-BR": () => import("virtual:luchikey-brand-locale/pt-BR"),
  ru: () => import("virtual:luchikey-brand-locale/ru"),
  tr: () => import("virtual:luchikey-brand-locale/tr"),
  zh: () => import("virtual:luchikey-brand-locale/zh"),
  "zh-TW": () => import("virtual:luchikey-brand-locale/zh-TW"),
};

/** 首帧必载品牌核心词典（剔除严格非首屏的二级页命名空间，减小 `await i18nReady` 关键路径解析体积）。 */
const BRAND_CORE_LOADERS: Record<
  Language,
  () => Promise<{ default: BrandLocalePayload }>
> = {
  de: () => import("virtual:luchikey-brand-core/de"),
  en: () => import("virtual:luchikey-brand-core/en"),
  ja: () => import("virtual:luchikey-brand-core/ja"),
  ko: () => import("virtual:luchikey-brand-core/ko"),
  "pt-BR": () => import("virtual:luchikey-brand-core/pt-BR"),
  ru: () => import("virtual:luchikey-brand-core/ru"),
  tr: () => import("virtual:luchikey-brand-core/tr"),
  zh: () => import("virtual:luchikey-brand-core/zh"),
  "zh-TW": () => import("virtual:luchikey-brand-core/zh-TW"),
};

/** 二级页品牌扩展词典（首帧渲染完成后立即异步补载并合并进资源包）。 */
const BRAND_REST_LOADERS: Record<
  Language,
  () => Promise<{ default: BrandLocalePayload }>
> = {
  de: () => import("virtual:luchikey-brand-rest/de"),
  en: () => import("virtual:luchikey-brand-rest/en"),
  ja: () => import("virtual:luchikey-brand-rest/ja"),
  ko: () => import("virtual:luchikey-brand-rest/ko"),
  "pt-BR": () => import("virtual:luchikey-brand-rest/pt-BR"),
  ru: () => import("virtual:luchikey-brand-rest/ru"),
  tr: () => import("virtual:luchikey-brand-rest/tr"),
  zh: () => import("virtual:luchikey-brand-rest/zh"),
  "zh-TW": () => import("virtual:luchikey-brand-rest/zh-TW"),
};

/** 完整自带品牌词典的语言：首帧无需阻塞等待 `en` 回退包，英文回退延迟到空闲后再补载。 */
const SELF_CONTAINED_LANGUAGES: ReadonlySet<Language> = new Set([
  "zh",
  "zh-TW",
  "en",
]);

const inFlightLoads = new Map<Language, Promise<ResourceKey>>();
const inFlightRestLoads = new Map<Language, Promise<void>>();
const loadedRestLanguages = new Set<Language>();

const loadLocaleResource = (
  language: Language,
  options?: { coreOnly?: boolean },
): Promise<ResourceKey> => {
  const existing = inFlightLoads.get(language);
  if (existing) return existing;
  const coreOnly = options?.coreOnly === true;
  const brandLoader = coreOnly
    ? BRAND_CORE_LOADERS[language]
    : BRAND_LOCALE_LOADERS[language];
  const promise = Promise.all([LOCALE_LOADERS[language](), brandLoader()])
    .then(([module, brandModule]) => {
      if (!coreOnly) {
        loadedRestLanguages.add(language);
      }
      return applyBrandOverlay(
        language,
        module.default as Record<string, unknown>,
        brandModule.default.overlay,
        brandModule.default.wording,
      ) as ResourceKey;
    })
    .finally(() => {
      inFlightLoads.delete(language);
    });
  inFlightLoads.set(language, promise);
  return promise;
};

/** 补载并合并指定语言的二级页品牌扩展词典（幂等、并发复用）。 */
export const ensureBrandRestLoaded = (language: Language): Promise<void> => {
  if (loadedRestLanguages.has(language)) return Promise.resolve();
  const existing = inFlightRestLoads.get(language);
  if (existing) return existing;
  const promise = BRAND_REST_LOADERS[language]()
    .then((restModule) => {
      loadedRestLanguages.add(language);
      const overlay = restModule.default?.overlay;
      if (overlay && Object.keys(overlay).length > 0) {
        i18n.addResourceBundle(language, "translation", overlay, true, true);
      }
    })
    .finally(() => {
      inFlightRestLoads.delete(language);
    });
  inFlightRestLoads.set(language, promise);
  return promise;
};

const BRAND_REST_IDLE_TIMEOUT_MS = 1500;

const scheduleDeferredBrandRest = (language: Language) => {
  if (loadedRestLanguages.has(language)) return;
  const run = () => {
    void ensureBrandRestLoaded(language).catch((error) => {
      reportFrontendError(
        `[i18n] Failed to load deferred brand locale ${language}`,
        error,
      );
    });
  };
  if (typeof window !== "undefined") {
    const win = window as Window & {
      requestIdleCallback?: (
        cb: () => void,
        options?: { timeout?: number },
      ) => number;
    };
    if (typeof win.requestIdleCallback === "function") {
      win.requestIdleCallback(run, { timeout: BRAND_REST_IDLE_TIMEOUT_MS });
      return;
    }
    window.setTimeout(run, 0);
    return;
  }
  queueMicrotask(run);
};

const hasPopulatedBundle = (language: Language): boolean => {
  if (!i18n.hasResourceBundle(language, "translation")) return false;
  const bundle = i18n.getResourceBundle(language, "translation") as
    | Record<string, unknown>
    | undefined;
  return Boolean(bundle && Object.keys(bundle).length > 0);
};

const enableEnglishFallback = (): void => {
  if (i18n.options.fallbackLng !== "en") {
    i18n.options.fallbackLng = "en";
  }
};

export const ensureLocaleLoaded = async (language: Language): Promise<void> => {
  if (hasPopulatedBundle(language)) {
    if (language === "en") {
      enableEnglishFallback();
    }
    if (!loadedRestLanguages.has(language)) {
      await ensureBrandRestLoaded(language);
    }
    return;
  }
  const resource = await loadLocaleResource(language);
  if (language === "en") {
    enableEnglishFallback();
  }
  i18n.addResourceBundle(language, "translation", resource, true, true);
};

let languageSwitchSeq = 0;
let pendingChangeLanguage: Promise<unknown> | null = null;

const applyLanguageSwitch = async (
  language: Language,
  seq: number,
): Promise<boolean> => {
  if (SELF_CONTAINED_LANGUAGES.has(language)) {
    await ensureLocaleLoaded(language);
  } else {
    await Promise.all([ensureLocaleLoaded(language), ensureLocaleLoaded("en")]);
  }
  if (seq !== languageSwitchSeq) return false;

  if (pendingChangeLanguage) {
    await pendingChangeLanguage.catch(() => {});
    if (seq !== languageSwitchSeq) return false;
  }

  if (i18n.language !== language) {
    const changePromise = i18n.changeLanguage(language);
    pendingChangeLanguage = changePromise;
    try {
      await changePromise;
    } finally {
      if (pendingChangeLanguage === changePromise) {
        pendingChangeLanguage = null;
      }
    }
  }
  return seq === languageSwitchSeq;
};

/**
 * 零闪屏切换界面语言：先把目标语言的底包与品牌覆盖包完全写入 i18next，再触发 `languageChanged`。
 * 使用单调递增序号避免并发切换乱序回写旧语言。
 */
export const switchLanguage = async (language: Language): Promise<void> => {
  const seq = ++languageSwitchSeq;
  await applyLanguageSwitch(language, seq);
};

registerLocaleLoader(ensureLocaleLoaded);

const FALLBACK_EN_PRELOAD_IDLE_TIMEOUT_MS = 8000;

const scheduleDeferredFallbackPreload = () => {
  if (typeof window === "undefined") return;
  const preload = () => {
    void ensureLocaleLoaded("en")
      .then(() => {
        enableEnglishFallback();
      })
      .catch((error) => {
        reportFrontendError(
          "[i18n] Failed to preload fallback locale en",
          error,
        );
      });
  };
  const win = window as Window & {
    requestIdleCallback?: (
      cb: () => void,
      options?: { timeout?: number },
    ) => number;
  };
  if (typeof win.requestIdleCallback === "function") {
    win.requestIdleCallback(preload, {
      timeout: FALLBACK_EN_PRELOAD_IDLE_TIMEOUT_MS,
    });
    return;
  }
  window.setTimeout(preload, FALLBACK_EN_PRELOAD_IDLE_TIMEOUT_MS);
};

const getInitialLanguage = (): Language => {
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem("language");
      if (isLanguage(stored)) {
        return stored;
      }
    } catch (error) {
      reportFrontendError(
        "[i18n] Failed to read stored language preference",
        error,
      );
    }
  }

  const navigatorLang =
    typeof navigator !== "undefined"
      ? (navigator.language?.toLowerCase() ??
        navigator.languages?.[0]?.toLowerCase())
      : undefined;

  return languageFromLocale(navigatorLang ?? "");
};

const initialLanguage = getInitialLanguage();
const shouldDeferEnglishFallback =
  SELF_CONTAINED_LANGUAGES.has(initialLanguage) && initialLanguage !== "en";
const useSplitBootBrand = SELF_CONTAINED_LANGUAGES.has(initialLanguage);

const localeBackend: BackendModule = {
  type: "backend",
  init() {},
  read(language, _namespace, callback) {
    if (!isLanguage(language)) {
      callback(null, {});
      return;
    }
    const coreOnly = useSplitBootBrand && language === initialLanguage;
    loadLocaleResource(language, { coreOnly })
      .then((resource) => {
        if (language === "en") {
          enableEnglishFallback();
        }
        callback(null, resource);
      })
      .catch((error) => callback(error as Error, null));
  },
};

// 页面 `<html lang>` 跟随界面语言：启动时的语言校正、设置页切换、托盘用量页
// 跟随都经 languageChanged，挂在这一处即可（#10097）。
syncDocumentLanguage(initialLanguage);
i18n.on("languageChanged", syncDocumentLanguage);

export const i18nReady: Promise<void> = i18n
  .use(localeBackend)
  .use(initReactI18next)
  .init({
    lng: initialLanguage, // 根据本地存储或系统语言按需加载初始语言
    fallbackLng: shouldDeferEnglishFallback ? false : "en", // 简/繁体首屏延迟 en 回退，避免 init 阶段同步下载 ~536 KB en 分包
    load: "currentOnly",
    partialBundledLanguages: true,

    interpolation: {
      escapeValue: false, // React 已经默认转义
    },

    react: {
      useSuspense: false,
    },

    // 开发模式下显示调试信息
    debug: false,
  })
  .then(async () => {
    if (SELF_CONTAINED_LANGUAGES.has(initialLanguage)) {
      if (!hasPopulatedBundle(initialLanguage)) {
        const resource = await loadLocaleResource(initialLanguage, {
          coreOnly: true,
        });
        if (initialLanguage === "en") {
          enableEnglishFallback();
        }
        i18n.addResourceBundle(
          initialLanguage,
          "translation",
          resource,
          true,
          true,
        );
      }
      scheduleDeferredBrandRest(initialLanguage);
      if (shouldDeferEnglishFallback) {
        // 简体/繁体自带完整品牌词典；en 回退包延迟到空闲再补载，避免首屏立即解析 ~536 KB JS
        scheduleDeferredFallbackPreload();
      }
      return;
    }
    await Promise.all([
      ensureLocaleLoaded(initialLanguage),
      ensureLocaleLoaded("en"),
    ]);
  });

/**
 * 用后端 settings.json 里保存的语言校正界面语言。
 *
 * 首屏语言取自 localStorage（同步可读），但它只是缓存：开发版与正式版的
 * WebView 来源不同、WebView 数据被清空时都会读不到或读到旧值，界面就落到
 * 系统语言。启动后拿到后端设置再对一次，不一致时切换并回写缓存。
 */
export const syncLanguageFromSettings = async (
  language?: string | null,
): Promise<void> => {
  if (!isLanguage(language)) return;
  const seq = ++languageSwitchSeq;

  await i18nReady;
  if (seq !== languageSwitchSeq) return;

  const applied = await applyLanguageSwitch(language, seq);
  if (!applied || seq !== languageSwitchSeq) return;

  try {
    if (window.localStorage.getItem("language") !== language) {
      window.localStorage.setItem("language", language);
    }
  } catch (error) {
    reportFrontendError("[i18n] Failed to persist language preference", error);
  }
};

export default i18n;
