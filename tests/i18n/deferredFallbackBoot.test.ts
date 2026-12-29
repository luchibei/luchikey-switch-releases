import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enReal from "@/i18n/locales/en.json";
import zhTWReal from "@/i18n/locales/zh-TW.json";

type IdleCb = () => void;

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("P1-1 deferred en fallback boot & P1-3 sequenced language switches", () => {
  const originalRequestIdleCallback = (
    window as Window & { requestIdleCallback?: unknown }
  ).requestIdleCallback;

  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.doUnmock("i18next");
    vi.doUnmock("@/i18n/locales/en.json");
    vi.doUnmock("@/i18n/locales/zh-TW.json");
    vi.doUnmock("virtual:luchikey-brand-locale/en");
    if (originalRequestIdleCallback === undefined) {
      Reflect.deleteProperty(window, "requestIdleCallback");
    } else {
      Object.defineProperty(window, "requestIdleCallback", {
        configurable: true,
        writable: true,
        value: originalRequestIdleCallback,
      });
    }
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("boots in zh without loading en chunks until idle preload, then restores en fallback", async () => {
    window.localStorage.setItem("language", "zh");

    let idleCallback: IdleCb | null = null;
    const idleMock = vi.fn((cb: IdleCb) => {
      idleCallback = cb;
      return 1;
    });
    (
      window as Window & {
        requestIdleCallback?: (
          cb: IdleCb,
          options?: { timeout?: number },
        ) => number;
      }
    ).requestIdleCallback = idleMock;

    const i18nextActual =
      await vi.importActual<typeof import("i18next")>("i18next");
    vi.doMock("i18next", () => ({
      ...i18nextActual,
      default: i18nextActual.createInstance(),
    }));

    const enLocaleLoad = vi.fn();
    const enBrandLoad = vi.fn();
    vi.doMock("@/i18n/locales/en.json", () => {
      enLocaleLoad();
      return { default: enReal };
    });
    vi.doMock("virtual:luchikey-brand-locale/en", async (importOriginal) => {
      enBrandLoad();
      return importOriginal();
    });

    const mod = await import("@/i18n");
    await mod.i18nReady;

    expect(mod.default.language).toBe("zh");
    expect(mod.default.hasResourceBundle("zh", "translation")).toBe(true);
    expect(mod.default.hasResourceBundle("en", "translation")).toBe(false);
    expect(enLocaleLoad).toHaveBeenCalledTimes(0);
    expect(enBrandLoad).toHaveBeenCalledTimes(0);
    expect(mod.default.options.fallbackLng).toBe(false);
    expect(mod.default.t("common.save")).not.toBe("common.save");
    // A7: brand-rest scheduled via requestIdleCallback({ timeout: 1500 }), en fallback via { timeout: 8000 }
    expect(idleMock).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 1500,
    });
    expect(idleMock).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 8000,
    });
    expect(idleCallback).not.toBeNull();

    // 空闲回调触发后才补载 en，并恢复 fallbackLng: "en"
    idleCallback!();
    await vi.waitFor(() => {
      expect(mod.default.hasResourceBundle("en", "translation")).toBe(true);
      expect(mod.default.options.fallbackLng).toBe("en");
    });

    expect(enLocaleLoad).toHaveBeenCalledTimes(1);
    expect(enBrandLoad).toHaveBeenCalledTimes(1);

    mod.default.addResource(
      "en",
      "translation",
      "__c3DeferredFallbackProbe__",
      "English fallback value",
    );
    expect(mod.default.t("__c3DeferredFallbackProbe__")).toBe(
      "English fallback value",
    );
  });

  it("boots in zh-TW without loading en chunks until explicit switch to en", async () => {
    window.localStorage.setItem("language", "zh-TW");

    let idleCallback: IdleCb | null = null;
    (
      window as Window & {
        requestIdleCallback?: (
          cb: IdleCb,
          options?: { timeout?: number },
        ) => number;
      }
    ).requestIdleCallback = vi.fn((cb: IdleCb) => {
      idleCallback = cb;
      return 1;
    });

    const i18nextActual =
      await vi.importActual<typeof import("i18next")>("i18next");
    vi.doMock("i18next", () => ({
      ...i18nextActual,
      default: i18nextActual.createInstance(),
    }));

    const enLocaleLoad = vi.fn();
    const enBrandLoad = vi.fn();
    vi.doMock("@/i18n/locales/en.json", () => {
      enLocaleLoad();
      return { default: enReal };
    });
    vi.doMock("virtual:luchikey-brand-locale/en", async (importOriginal) => {
      enBrandLoad();
      return importOriginal();
    });

    const mod = await import("@/i18n");
    await mod.i18nReady;

    expect(mod.default.language).toBe("zh-TW");
    expect(mod.default.hasResourceBundle("zh-TW", "translation")).toBe(true);
    expect(mod.default.hasResourceBundle("en", "translation")).toBe(false);
    expect(enLocaleLoad).toHaveBeenCalledTimes(0);
    expect(enBrandLoad).toHaveBeenCalledTimes(0);
    expect(mod.default.options.fallbackLng).toBe(false);
    expect(idleCallback).not.toBeNull();

    await mod.switchLanguage("en");
    expect(mod.default.language).toBe("en");
    expect(enLocaleLoad).toHaveBeenCalledTimes(1);
    expect(enBrandLoad).toHaveBeenCalledTimes(1);
    expect(mod.default.options.fallbackLng).toBe("en");
  });

  it("keeps eager en fallback when booting in a non-self-contained language (ja)", async () => {
    window.localStorage.setItem("language", "ja");

    const i18nextActual =
      await vi.importActual<typeof import("i18next")>("i18next");
    vi.doMock("i18next", () => ({
      ...i18nextActual,
      default: i18nextActual.createInstance(),
    }));

    const enLocaleLoad = vi.fn();
    vi.doMock("@/i18n/locales/en.json", () => {
      enLocaleLoad();
      return { default: enReal };
    });

    const mod = await import("@/i18n");
    await mod.i18nReady;

    expect(mod.default.language).toBe("ja");
    expect(mod.default.hasResourceBundle("ja", "translation")).toBe(true);
    expect(mod.default.hasResourceBundle("en", "translation")).toBe(true);
    expect(enLocaleLoad).toHaveBeenCalledTimes(1);
    expect(mod.default.options.fallbackLng).toBe("en");
  });

  it("guards syncLanguageFromSettings and switchLanguage against out-of-order async races", async () => {
    window.localStorage.setItem("language", "zh");

    (
      window as Window & {
        requestIdleCallback?: (
          cb: IdleCb,
          options?: { timeout?: number },
        ) => number;
      }
    ).requestIdleCallback = vi.fn(() => 1);

    const i18nextActual =
      await vi.importActual<typeof import("i18next")>("i18next");
    vi.doMock("i18next", () => ({
      ...i18nextActual,
      default: i18nextActual.createInstance(),
    }));

    const enGate = deferred<{ default: typeof enReal }>();
    const zhTwGate = deferred<{ default: typeof zhTWReal }>();

    vi.doMock("@/i18n/locales/en.json", () => enGate.promise);
    vi.doMock("@/i18n/locales/zh-TW.json", () => zhTwGate.promise);

    const mod = await import("@/i18n");
    await mod.i18nReady;
    expect(mod.default.language).toBe("zh");

    // 竞态 1: zh -> en（慢）-> zh（缓存命中），随后慢 en 完成，绝不能覆盖回 en 或改写 localStorage
    const slowEn = mod.syncLanguageFromSettings("en");
    const fastZh = mod.syncLanguageFromSettings("zh");
    await fastZh;
    expect(mod.default.language).toBe("zh");
    expect(window.localStorage.getItem("language")).toBe("zh");

    // 竞态 2: 接着切到 zh-TW，再让更早的 en 与 zh-TW 乱序完成，最终必须停在 zh-TW
    const toZhTw = mod.syncLanguageFromSettings("zh-TW");
    zhTwGate.resolve({ default: zhTWReal });
    await toZhTw;
    expect(mod.default.language).toBe("zh-TW");
    expect(window.localStorage.getItem("language")).toBe("zh-TW");

    enGate.resolve({ default: enReal });
    await slowEn;
    expect(mod.default.language).toBe("zh-TW");
    expect(window.localStorage.getItem("language")).toBe("zh-TW");

    // 竞态 3: in-flight changeLanguage("en") 尚未落定期间发起 switchLanguage("zh")，最终必须落在 zh
    const realChange = mod.default.changeLanguage.bind(mod.default);
    const changeGate = deferred<void>();
    let interceptOnce = true;
    const changeSpy = vi
      .spyOn(mod.default, "changeLanguage")
      .mockImplementation(async (lng, cb) => {
        if (interceptOnce && lng === "en") {
          interceptOnce = false;
          await changeGate.promise;
        }
        return realChange(lng, cb);
      });

    const pEn = mod.syncLanguageFromSettings("en");
    await Promise.resolve();
    const pZh = mod.switchLanguage("zh");
    changeGate.resolve();
    await Promise.all([pEn, pZh]);

    expect(mod.default.language).toBe("zh");
    // 被覆盖的 syncLanguageFromSettings("en") 不得在落定后覆盖 localStorage
    expect(window.localStorage.getItem("language")).toBe("zh-TW");
    changeSpy.mockRestore();
  });
});
