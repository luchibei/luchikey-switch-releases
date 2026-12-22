import { describe, expect, it } from "vitest";
import { shopSourceFamilyForHost, shopUrlFor } from "@/lib/luchikey/shopUrl";

describe("shopUrlFor", () => {
  it("appends src, theme and lang parameters and resolves mirror domain families", () => {
    expect(shopUrlFor({ dark: true, language: "zh-CN" })).toBe(
      "https://home.luchikey.org/?src=ai&theme=dark&lang=zh-CN",
    );
    expect(shopUrlFor({ dark: false, language: "en" })).toBe(
      "https://home.luchikey.org/?src=ai&theme=light&lang=en-US",
    );
    expect(shopUrlFor({ dark: false, language: "zh-TW" })).toBe(
      "https://home.luchikey.org/?src=ai&theme=light&lang=zh-CN",
    );
    expect(
      shopUrlFor({
        dark: false,
        language: "zh-CN",
        relayHostOrUrl: "https://sub2api.luchi.cc",
      }),
    ).toBe("https://shop.luchi.cc/?src=cc&theme=light&lang=zh-CN");
    expect(
      shopUrlFor({
        dark: false,
        language: "zh-CN",
        relayHostOrUrl: "https://luchikeyai.com",
      }),
    ).toBe("https://home.luchikey.org/?src=ai&theme=light&lang=zh-CN");
    expect(
      shopUrlFor({
        dark: true,
        language: "en-US",
        relayHostOrUrl: "https://app.luchikey.org",
        path: "guest/orders",
      }),
    ).toBe(
      "https://home.luchikey.org/guest/orders?src=org&theme=dark&lang=en-US",
    );
    expect(shopSourceFamilyForHost("sub2api.luchikey.cn")).toBe("cn");
    expect(shopSourceFamilyForHost("sub2api.luchikey.com")).toBe("com");
  });
});
