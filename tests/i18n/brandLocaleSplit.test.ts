import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import i18n from "i18next";
import { editionTranslation } from "@/i18n/brand";
import { applyBrandOverlay } from "@/i18n/brandCore";
import {
  getRegisteredLocaleLoader,
  registerLocaleLoader,
} from "@/i18n/localeLoaderRegistry";
import { useSettingsForm } from "@/hooks/useSettingsForm";
import de from "@/i18n/locales/de.json";
import en from "@/i18n/locales/en.json";
import ja from "@/i18n/locales/ja.json";
import ko from "@/i18n/locales/ko.json";
import ru from "@/i18n/locales/ru.json";
import tr from "@/i18n/locales/tr.json";
import zh from "@/i18n/locales/zh.json";
import zhTW from "@/i18n/locales/zh-TW.json";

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
});
