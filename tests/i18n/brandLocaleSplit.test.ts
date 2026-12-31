import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import i18n from "i18next";
import { editionTranslation } from "@/i18n/brand";
import { applyBrandOverlay } from "@/i18n/brandCore";
import {
  DEFERRED_LUCHIKEY_KEYS,
  luchikeyBrandLocalePlugin,
  // @ts-expect-error -- untyped Vite .mjs plugin module
} from "../../luchikey/vite/brandLocalePlugin.mjs";
import {
  getRegisteredLocaleLoader,
  registerLocaleLoader,
} from "@/i18n/localeLoaderRegistry";
import { useSettingsForm } from "@/hooks/useSettingsForm";
import de from "@/i18n/locales/de.json";
import en from "@/i18n/locales/en.json";
import ja from "@/i18n/locales/ja.json";
import ko from "@/i18n/locales/ko.json";
import ptBR from "@/i18n/locales/pt-BR.json";
import ru from "@/i18n/locales/ru.json";
import tr from "@/i18n/locales/tr.json";
import zh from "@/i18n/locales/zh.json";
import zhTW from "@/i18n/locales/zh-TW.json";

const reportFrontendErrorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/frontendLogger", () => ({
  reportFrontendError: reportFrontendErrorMock,
}));

const useSettingsQueryMock = vi.fn();
vi.mock("@/lib/query", () => ({
  useSettingsQuery: (...args: unknown[]) => useSettingsQueryMock(...args),
}));

const VIRTUAL_LOADERS = {
  zh: () => import("virtual:luchikey-brand-locale/zh"),
  "zh-TW": () => import("virtual:luchikey-brand-locale/zh-TW"),
  en: () => import("virtual:luchikey-brand-locale/en"),
  de: () => import("virtual:luchikey-brand-locale/de"),
  ja: () => import("virtual:luchikey-brand-locale/ja"),
  ko: () => import("virtual:luchikey-brand-locale/ko"),
  "pt-BR": () => import("virtual:luchikey-brand-locale/pt-BR"),
  ru: () => import("virtual:luchikey-brand-locale/ru"),
  tr: () => import("virtual:luchikey-brand-locale/tr"),
} as const;

const UPSTREAM = {
  zh,
  "zh-TW": zhTW,
  en,
  de,
  ja,
  ko,
  "pt-BR": ptBR,
  ru,
  tr,
} as const;

describe("B1 per-locale virtual brand split", () => {
  it.each(Object.keys(VIRTUAL_LOADERS) as Array<keyof typeof VIRTUAL_LOADERS>)(
    "virtual:luchikey-brand-locale/%s matches editionTranslation() losslessly",
    async (locale) => {
      const mod = await VIRTUAL_LOADERS[locale]();
      const splitResult = applyBrandOverlay(
        locale,
        UPSTREAM[locale],
        mod.default.overlay,
        mod.default.wording,
      );
      const monolithResult = editionTranslation(locale, UPSTREAM[locale]);
      expect(splitResult).toEqual(monolithResult);
    },
  );

  it("awaits locale loader before changeLanguage and drops stale racing switches", async () => {
    const prevLoader = getRegisteredLocaleLoader();
    const deferreds = new Map<string, () => void>();
    const loader = vi.fn(
      (lang: string) =>
        new Promise<void>((resolve) => {
          deferreds.set(lang, resolve);
        }),
    );
    registerLocaleLoader(loader);

    useSettingsQueryMock.mockReturnValue({ data: null, isLoading: false });
    (i18n as { language: string }).language = "zh";
    const changeSpy = vi
      .spyOn(i18n, "changeLanguage")
      .mockImplementation(async (lang?: string) => {
        if (lang) (i18n as { language: string }).language = lang;
        return i18n.t;
      });

    try {
      const { result } = renderHook(() => useSettingsForm());

      act(() => {
        result.current.updateSettings({ language: "en" });
      });
      // 资源未加载完成前不触发 changeLanguage（零 key-flash）
      expect(loader).toHaveBeenCalledWith("en");
      expect(changeSpy).not.toHaveBeenCalled();

      // 快速再切到 zh-TW，先完成 zh-TW 后完成较慢的 en
      act(() => {
        result.current.updateSettings({ language: "zh-TW" });
      });
      expect(loader).toHaveBeenCalledWith("zh-TW");
      expect(changeSpy).not.toHaveBeenCalled();

      await act(async () => {
        deferreds.get("zh-TW")?.();
        await Promise.resolve();
      });
      expect(changeSpy).toHaveBeenCalledTimes(1);
      expect(changeSpy).toHaveBeenCalledWith("zh-TW");

      // 迟到的 en 承诺解析后必须被序号守卫丢弃，不能倒回 en
      await act(async () => {
        deferreds.get("en")?.();
        await Promise.resolve();
      });
      expect(changeSpy).toHaveBeenCalledTimes(1);
    } finally {
      changeSpy.mockRestore();
      registerLocaleLoader(prevLoader);
    }
  });

  it("cancels an in-flight switch when reverting back to the current language (zh -> en -> zh)", async () => {
    const prevLoader = getRegisteredLocaleLoader();
    let resolveEn: (() => void) | undefined;
    const loader = vi.fn(
      (lang: string) =>
        new Promise<void>((resolve) => {
          if (lang === "en") resolveEn = resolve;
          else resolve();
        }),
    );
    registerLocaleLoader(loader);

    useSettingsQueryMock.mockReturnValue({ data: null, isLoading: false });
    (i18n as { language: string }).language = "zh";
    const changeSpy = vi
      .spyOn(i18n, "changeLanguage")
      .mockImplementation(async (lang?: string) => {
        if (lang) (i18n as { language: string }).language = lang;
        return i18n.t;
      });

    try {
      const { result } = renderHook(() => useSettingsForm());

      act(() => {
        result.current.updateSettings({ language: "en" });
      });
      expect(loader).toHaveBeenCalledWith("en");
      expect(changeSpy).not.toHaveBeenCalled();

      // 用户在 en 尚未加载完前立即点回 zh（当前 i18n.language 仍是 zh）
      act(() => {
        result.current.updateSettings({ language: "zh" });
      });

      await act(async () => {
        resolveEn?.();
        await Promise.resolve();
      });

      // 迟到的 en 必须被取消，不能把界面改回 en
      expect(changeSpy).not.toHaveBeenCalled();
      expect(i18n.language).toBe("zh");
    } finally {
      changeSpy.mockRestore();
      registerLocaleLoader(prevLoader);
    }
  });

  it("does not invoke changeLanguage when locale preload rejects, and still recovers on a later switch", async () => {
    const prevLoader = getRegisteredLocaleLoader();
    const loader = vi
      .fn<(lang: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("chunk load failed"))
      .mockResolvedValueOnce(undefined);
    registerLocaleLoader(loader);

    useSettingsQueryMock.mockReturnValue({ data: null, isLoading: false });
    (i18n as { language: string }).language = "zh";
    reportFrontendErrorMock.mockClear();
    const changeSpy = vi
      .spyOn(i18n, "changeLanguage")
      .mockImplementation(async (lang?: string) => {
        if (lang) (i18n as { language: string }).language = lang;
        return i18n.t;
      });

    try {
      const { result } = renderHook(() => useSettingsForm());

      await act(async () => {
        result.current.updateSettings({ language: "en" });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(reportFrontendErrorMock).toHaveBeenCalled();
      expect(changeSpy).not.toHaveBeenCalled();
      expect(i18n.language).toBe("zh");

      await act(async () => {
        result.current.updateSettings({ language: "zh-TW" });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(changeSpy).toHaveBeenCalledTimes(1);
      expect(changeSpy).toHaveBeenCalledWith("zh-TW");
      expect(i18n.language).toBe("zh-TW");
    } finally {
      changeSpy.mockRestore();
      registerLocaleLoader(prevLoader);
    }
  });

  it("splits brand-core and brand-rest disjointly so boot skips deferred secondary namespaces", async () => {
    const [coreZh, restZh, fullZh] = await Promise.all([
      import("virtual:luchikey-brand-core/zh"),
      import("virtual:luchikey-brand-rest/zh"),
      import("virtual:luchikey-brand-locale/zh"),
    ]);

    const coreLk = (coreZh.default.overlay.luchikey ?? {}) as Record<
      string,
      unknown
    >;
    const restLk = (restZh.default.overlay.luchikey ?? {}) as Record<
      string,
      unknown
    >;
    const fullLk = (fullZh.default.overlay.luchikey ?? {}) as Record<
      string,
      unknown
    >;

    // core 与 rest 互斥且并集无损还原完整 luchikey 词典
    for (const key of Object.keys(restLk)) {
      expect(key in coreLk, `${key} should not duplicate in core`).toBe(false);
      expect(DEFERRED_LUCHIKEY_KEYS.has(key)).toBe(true);
    }
    // A7 安全下沉 6 键在 rest 中，首屏必填 studio / profile 绝不误下沉
    for (const key of [
      "keyTools",
      "pricing",
      "twoFactor",
      "keyEdit",
      "extraGroups",
      "deeplinkErrors",
    ]) {
      expect(key in restLk, `${key} should be deferred to rest`).toBe(true);
      expect(key in coreLk, `${key} should not stay in core`).toBe(false);
    }
    for (const coreOnlyKey of ["studio", "profile"]) {
      expect(
        DEFERRED_LUCHIKEY_KEYS.has(coreOnlyKey),
        `${coreOnlyKey} must stay in boot-critical core`,
      ).toBe(false);
      expect(coreOnlyKey in coreLk).toBe(true);
    }
    expect({ ...coreLk, ...restLk }).toEqual(fullLk);
    // 确有可观的二级页词条移出首屏 core
    expect(Object.keys(restLk).length).toBeGreaterThanOrEqual(40);
    expect(Buffer.byteLength(JSON.stringify(restLk))).toBeGreaterThan(110_000);
  });

  it("injects zh + brand-core-zh modulepreload into index.html only (never tray-panel.html) and preserves inline CSP script hash", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const plugin = luchikeyBrandLocalePlugin(repoRoot);
    plugin.configResolved?.({ base: "./" });

    const zhPath = path.resolve(repoRoot, "src/i18n/locales/zh.json");
    const mockBundle = {
      "assets/zh-TEST1234.js": {
        type: "chunk",
        fileName: "assets/zh-TEST1234.js",
        facadeModuleId: zhPath,
        moduleIds: [zhPath],
        imports: [],
      },
      "assets/brand-core-zh-TEST5678.js": {
        type: "chunk",
        fileName: "assets/brand-core-zh-TEST5678.js",
        facadeModuleId: "\0virtual:luchikey-brand-locale/brand-core-zh.js",
        moduleIds: ["\0virtual:luchikey-brand-locale/brand-core-zh.js"],
        imports: [],
      },
      "assets/brand-rest-zh-TEST9999.js": {
        type: "chunk",
        fileName: "assets/brand-rest-zh-TEST9999.js",
        facadeModuleId: "\0virtual:luchikey-brand-locale/brand-rest-zh.js",
        moduleIds: ["\0virtual:luchikey-brand-locale/brand-rest-zh.js"],
        imports: [],
      },
    };

    const indexHtml = readFileSync(
      path.resolve(repoRoot, "src/index.html"),
      "utf8",
    );
    const mainTags = plugin.transformIndexHtml.handler(indexHtml, {
      bundle: mockBundle,
      chunk: { name: "main" },
      filename: path.resolve(repoRoot, "src/index.html"),
    });
    expect(mainTags).toEqual([
      {
        tag: "link",
        attrs: {
          rel: "modulepreload",
          crossorigin: true,
          href: "./assets/zh-TEST1234.js",
        },
        injectTo: "head",
      },
      {
        tag: "link",
        attrs: {
          rel: "modulepreload",
          crossorigin: true,
          href: "./assets/brand-core-zh-TEST5678.js",
        },
        injectTo: "head",
      },
    ]);

    // 托盘入口绝不注入主窗语言包 modulepreload
    const trayTags = plugin.transformIndexHtml.handler(indexHtml, {
      bundle: mockBundle,
      chunk: { name: "tray-panel" },
      filename: path.resolve(repoRoot, "src/tray-panel.html"),
    });
    expect(trayTags).toBeUndefined();

    // CSP 铁律：src/index.html 内联脚本 SHA-256 仍与 tauri.conf.json 钉死值一致
    const inlineMatch = indexHtml.match(/<script>([\s\S]*?)<\/script>/);
    expect(inlineMatch).not.toBeNull();
    const sha256 = createHash("sha256")
      .update(inlineMatch![1], "utf8")
      .digest("base64");
    const tauriConf = readFileSync(
      path.resolve(repoRoot, "src-tauri/tauri.conf.json"),
      "utf8",
    );
    expect(tauriConf).toContain(`'sha256-${sha256}'`);
  });
});
