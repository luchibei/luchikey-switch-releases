import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import en from "./locales/en.json";
import zh from "./locales/zh.json";
import { isLanguage, languageFromLocale, type Language } from "./languages";
import { editionTranslation } from "./brand";

const getInitialLanguage = (): Language => {
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem("language");
      if (isLanguage(stored)) {
        return stored;
      }
    } catch (error) {
      console.warn("[i18n] Failed to read stored language preference", error);
    }
  }

  const navigatorLang =
    typeof navigator !== "undefined"
      ? (navigator.language?.toLowerCase() ??
        navigator.languages?.[0]?.toLowerCase())
      : undefined;

  return languageFromLocale(navigatorLang ?? "");
};

const INITIAL_LANGUAGE: Language = getInitialLanguage();

const STATIC_LOCALES: Partial<Record<Language, Record<string, unknown>>> = {
  en,
  zh,
};

const LAZY_LOCALE_LOADERS: Partial<
  Record<Language, () => Promise<{ default: Record<string, unknown> }>>
> = {
  de: () => import("./locales/de.json"),
  ja: () => import("./locales/ja.json"),
  ko: () => import("./locales/ko.json"),
  ru: () => import("./locales/ru.json"),
  tr: () => import("./locales/tr.json"),
  "zh-TW": () => import("./locales/zh-TW.json"),
};

const transformedLanguages = new Set<Language>();
const rawLocales: Partial<Record<Language, Record<string, unknown>>> = {
  ...STATIC_LOCALES,
};
const transformedBundles: Partial<Record<Language, Record<string, unknown>>> =
  {};
const pendingLoads = new Map<Language, Promise<void>>();

function ensureTransformedBundle(
  language: Language,
  rawBundle: Record<string, unknown>,
): Record<string, unknown> {
  const cached = transformedBundles[language];
  if (cached) return cached;
  const transformed = editionTranslation(language, rawBundle);
  transformedBundles[language] = transformed;
  transformedLanguages.add(language);
  if (i18n.isInitialized) {
    i18n.addResourceBundle(language, "translation", transformed, true, true);
  }
  return transformed;
}

function loadLocale(language: Language): Promise<void> {
  if (transformedLanguages.has(language)) {
    return Promise.resolve();
  }
  const existingRaw = rawLocales[language];
  if (existingRaw) {
    ensureTransformedBundle(language, existingRaw);
    return Promise.resolve();
  }
  const existingLoad = pendingLoads.get(language);
  if (existingLoad) {
    return existingLoad;
  }
  const loader = LAZY_LOCALE_LOADERS[language];
  if (!loader) {
    return Promise.resolve();
  }
  const task = loader()
    .then((mod) => {
      const bundle = mod.default;
      rawLocales[language] = bundle;
      ensureTransformedBundle(language, bundle);
    })
    .finally(() => {
      pendingLoads.delete(language);
    });
  pendingLoads.set(language, task);
  return task;
}

if (!(INITIAL_LANGUAGE in STATIC_LOCALES)) {
  await loadLocale(INITIAL_LANGUAGE);
}

// LuchiKey 版：首屏仅静态打入 en/zh，非主语言按需动态 import 并缓存品牌转换结果，
// 避免启动期对 8 套完整语言 JSON 同步打包并跑上万次品牌正则。
const startupLanguages = new Set<Language>(["en", INITIAL_LANGUAGE]);
const resources: Record<string, { translation: Record<string, unknown> }> = {};
for (const lng of startupLanguages) {
  const raw = rawLocales[lng];
  if (raw) {
    resources[lng] = { translation: ensureTransformedBundle(lng, raw) };
  }
}

i18n.use(initReactI18next).init({
  resources,
  lng: INITIAL_LANGUAGE, // 根据本地存储或系统语言选择默认语言
  fallbackLng: "en", // 如果缺少对应语言翻译则退回英文

  interpolation: {
    escapeValue: false, // React 已经默认转义
  },

  // 开发模式下显示调试信息
  debug: false,
});

let latestChangeSeq = 0;

const rawChangeLanguage = i18n.changeLanguage.bind(i18n);
i18n.changeLanguage = ((
  lng?: string,
  callback?: Parameters<typeof i18n.changeLanguage>[1],
) => {
  const seq = ++latestChangeSeq;
  if (isLanguage(lng) && !transformedLanguages.has(lng)) {
    if (rawLocales[lng]) {
      ensureTransformedBundle(lng, rawLocales[lng]!);
      return rawChangeLanguage(lng, callback);
    }
    // 保留 i18n.language 同步更新以兼容 syncLanguageFromSettings 的同步读取，
    // 动态包就绪后仅在未被 newer changeLanguage 覆盖时补一次切换刷新。
    void rawChangeLanguage(lng);
    return loadLocale(lng).then(() => {
      if (seq !== latestChangeSeq) {
        const currentT = i18n.t.bind(i18n);
        callback?.(null, currentT);
        return currentT;
      }
      return rawChangeLanguage(lng, callback);
    });
  }
  return rawChangeLanguage(lng, callback);
}) as typeof i18n.changeLanguage;

/**
 * 用后端 settings.json 里保存的语言校正界面语言。
 *
 * 首屏语言取自 localStorage（同步可读），但它只是缓存：开发版与正式版的
 * WebView 来源不同、WebView 数据被清空时都会读不到或读到旧值，界面就落到
 * 系统语言。启动后拿到后端设置再对一次，不一致时切换并回写缓存。
 */
export const syncLanguageFromSettings = (language?: string | null): void => {
  if (!isLanguage(language)) return;

  if (i18n.language !== language) {
    void Promise.resolve(i18n.changeLanguage(language)).catch((error) => {
      console.warn("[i18n] Failed to load language bundle", error);
    });
  } else if (!transformedLanguages.has(language)) {
    void loadLocale(language).catch((error) => {
      console.warn("[i18n] Failed to load language bundle", error);
    });
  }

  try {
    if (window.localStorage.getItem("language") !== language) {
      window.localStorage.setItem("language", language);
    }
  } catch (error) {
    console.warn("[i18n] Failed to persist language preference", error);
  }
};

export default i18n;
