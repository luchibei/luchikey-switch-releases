import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { isAffiliateQuotaEmpty, inviteLink } from "@/lib/api/relayAffiliate";
import {
  affiliateShareText,
  formatRate,
} from "@/components/luchikey/wallet/affiliateText";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("formatRate", () => {
  it("trims trailing zeros and keeps at most two decimals", () => {
    expect(formatRate(20, "zh")).toBe("20%");
    expect(formatRate(12.5, "zh")).toBe("12.5%");
    expect(formatRate(12.5, "en")).toBe("12.5%");
    expect(formatRate(33.3333, "zh")).toBe("33.33%");
    expect(formatRate(0, "zh")).toBe("0%");
  });

  it("treats a number it cannot read as zero", () => {
    expect(formatRate(Number.NaN, "zh")).toBe("0%");
    expect(formatRate(Number.POSITIVE_INFINITY, "zh")).toBe("0%");
  });
});

describe("affiliateShareText", () => {
  it("names the rate and ends with the invite link on its own line", () => {
    const link = inviteLink("ABCD2345EFGH");
    expect(link).toBe("https://sub2api.luchikey.com/register?aff=ABCD2345EFGH");
    const text = affiliateShareText(i18n.getFixedT("zh"), link, "20%");
    expect(text).toContain("20%");
    expect(text).toContain("LuchiKey");
    expect(text).not.toContain("提现");
    expect(text.endsWith(`\n${link}`)).toBe(true);
  });
});

describe("isAffiliateQuotaEmpty", () => {
  it("only matches the gateway's empty-quota reason", () => {
    expect(
      isAffiliateQuotaEmpty({
        kind: "invalidRequest",
        reason: "AFFILIATE_QUOTA_EMPTY",
        status: 400,
        message: "no affiliate quota available to transfer",
      }),
    ).toBe(true);
    expect(isAffiliateQuotaEmpty({ kind: "network", message: "offline" })).toBe(
      false,
    );
    expect(isAffiliateQuotaEmpty(new Error("AFFILIATE_QUOTA_EMPTY"))).toBe(
      false,
    );
  });
});
