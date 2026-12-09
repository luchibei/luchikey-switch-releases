import { describe, expect, it } from "vitest";
import { shopUrlFor } from "@/lib/luchikey/shopUrl";

describe("shopUrlFor", () => {
  it("appends theme and lang parameters", () => {
    expect(shopUrlFor({ dark: true, language: "zh-CN" })).toBe(
      "https://shop.luchi.cc/?theme=dark&lang=zh-CN",
    );
    expect(shopUrlFor({ dark: false, language: "en" })).toBe(
      "https://shop.luchi.cc/?theme=light&lang=en-US",
    );
    expect(shopUrlFor({ dark: false, language: "zh-TW" })).toBe(
      "https://shop.luchi.cc/?theme=light&lang=zh-CN",
    );
  });
});
