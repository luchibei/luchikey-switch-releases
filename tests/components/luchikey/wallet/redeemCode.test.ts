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

  it("returns null for sentences, empty strings, or invalid URLs", () => {
    expect(extractRedeemCode("")).toBeNull();
    expect(extractRedeemCode("this is a long sentence with spaces")).toBeNull();
    expect(extractRedeemCode("https://sub2api.luchikey.com/redeem")).toBeNull();
  });
});
