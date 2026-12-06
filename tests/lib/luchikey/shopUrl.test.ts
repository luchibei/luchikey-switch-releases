import { describe, expect, it } from "vitest";
import { shopUrlFor } from "@/lib/luchikey/shopUrl";

describe("shopUrlFor", () => {
  it("appends theme and lang parameters", () => {
    expect(shopUrlFor({ dark: true, language: "zh-CN" })).toBe(
      "https://shop.luchikey.com/?theme=dark&lang=zh-CN",
    );
    expect(shopUrlFor({ dark: false, language: "en" })).toBe(
      "https://shop.luchikey.com/?theme=light&lang=en-US",
    );
    expect(shopUrlFor({ dark: false, language: "zh-TW" })).toBe(
      "https://shop.luchikey.com/?theme=light&lang=zh-CN",
    );
  });
});
