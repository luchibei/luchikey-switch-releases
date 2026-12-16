import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PRICE_PREFS,
  PRICE_PREFS_STORAGE_KEY,
  loadPricePrefs,
  savePricePrefs,
} from "@/components/luchikey/prices/pricePrefs";

describe("pricePrefs", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("returns defaults when storage is empty or malformed JSON", () => {
    expect(loadPricePrefs()).toEqual(DEFAULT_PRICE_PREFS);
    window.localStorage.setItem(PRICE_PREFS_STORAGE_KEY, "{bad-json");
    expect(loadPricePrefs()).toEqual(DEFAULT_PRICE_PREFS);
  });

  it("falls back only invalid fields while keeping valid ones", () => {
    window.localStorage.setItem(
      PRICE_PREFS_STORAGE_KEY,
      JSON.stringify({
        mode: "byModel",
        platform: "anthropic",
        groupId: -5,
        rate: "bad",
        imageOnly: true,
      }),
    );
    expect(loadPricePrefs()).toEqual({
      mode: "byModel",
      platform: "anthropic",
      groupId: "all",
      rate: "all",
      imageOnly: true,
    });
  });

  it("returns false when localStorage.setItem throws", () => {
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("quota");
      });
    expect(savePricePrefs(DEFAULT_PRICE_PREFS)).toBe(false);
    spy.mockRestore();
  });
});
