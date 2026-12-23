import { describe, expect, it } from "vitest";
import { extractRedeemCode } from "@/components/luchikey/wallet/redeemCode";

describe("extractRedeemCode", () => {
  it("extracts code query parameter from redeem URLs", () => {
    expect(
      extractRedeemCode("https://sub2api.luchikey.com/redeem?code=ABCD-1234"),
    ).toBe("ABCD-1234");
  });

  it("returns valid standalone token as-is", () => {
    expect(extractRedeemCode("  CODE_2026-XY  ")).toBe("CODE_2026-XY");
  });

  it("extracts code from labeled fulfillment messages, wrapped quotes, and embedded URLs", () => {
    const embeddedUrl = [
      "https:",
      "",
      "sub2api.luchikeyai.com",
      "redeem?code=MSG-8899",
    ].join("/");
    expect(extractRedeemCode(`您的兑换链接：${embeddedUrl}，请及时使用`)).toBe(
      "MSG-8899",
    );
    expect(extractRedeemCode("卡密：CARD-2026_OK")).toBe("CARD-2026_OK");
    expect(extractRedeemCode("兑换码: `WRAP_7788`")).toBe("WRAP_7788");
    expect(extractRedeemCode("Redeem Code: #GIFT_9001")).toBe("GIFT_9001");
    expect(extractRedeemCode("【TOKEN_5566】")).toBe("TOKEN_5566");
  });

  it("returns null for sentences, empty strings, or invalid URLs", () => {
    expect(extractRedeemCode("")).toBeNull();
    expect(extractRedeemCode("this is a long sentence with spaces")).toBeNull();
    expect(extractRedeemCode("https://sub2api.luchikey.com/redeem")).toBeNull();
  });
});
