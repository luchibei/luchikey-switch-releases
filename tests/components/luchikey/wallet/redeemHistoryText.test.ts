import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RedeemRecord } from "@/lib/api/relayRedeem";
import {
  formatRedeemTime,
  maskRedeemCode,
  redeemKind,
  redeemTypeLabel,
  redeemValue,
} from "@/components/luchikey/wallet/redeemHistoryText";

const record = (
  type: string,
  value: number,
  extra: Partial<RedeemRecord> = {},
): RedeemRecord => ({
  id: 1,
  code: "ABCDEFGHIJKL",
  type,
  value,
  status: "used",
  usedAt: "2026-11-24T10:00:00Z",
  validityDays: 0,
  groupName: null,
  notes: null,
  ...extra,
});

const t = () => i18n.getFixedT("zh");

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle("en", "translation", EDITION_MESSAGES.en, true, true);
});

describe("redeemKind / redeemTypeLabel", () => {
  it("groups the gateway's types and names them", () => {
    expect(redeemKind("balance")).toBe("balance");
    expect(redeemKind("affiliate_balance")).toBe("balance");
    expect(redeemKind("admin_balance")).toBe("balance");
    expect(redeemKind("concurrency")).toBe("concurrency");
    expect(redeemKind("admin_concurrency")).toBe("concurrency");
    expect(redeemKind("subscription")).toBe("subscription");
    expect(redeemKind("invitation")).toBe("invitation");
    expect(redeemKind("lottery_prize")).toBe("other");

    expect(redeemTypeLabel(t(), "affiliate_balance")).toBe("返利转入");
    expect(redeemTypeLabel(t(), "admin_concurrency")).toBe("管理员调整并发");
  });

  it("shows unknown types as they are, without looking them up", () => {
    expect(redeemTypeLabel(t(), "lottery_prize")).toBe("lottery_prize");
    // 原型上的名字、带点的名字都不当成文案的键
    expect(redeemTypeLabel(t(), "toString")).toBe("toString");
    expect(redeemTypeLabel(t(), "types.balance")).toBe("types.balance");
    expect(redeemKind("constructor")).toBe("other");
  });
});

describe("redeemValue", () => {
  it("signs amounts and counts, with a real minus sign", () => {
    expect(redeemValue(t(), record("balance", 10), "zh")).toEqual({
      text: "+$10.00",
      tone: "gain",
    });
    expect(redeemValue(t(), record("admin_balance", -2.5), "zh")).toEqual({
      text: "−$2.50",
      tone: "loss",
    });
    expect(redeemValue(t(), record("concurrency", 2), "zh")).toEqual({
      text: "+2",
      tone: "gain",
    });
    expect(redeemValue(t(), record("admin_concurrency", -1), "zh")).toEqual({
      text: "−1",
      tone: "loss",
    });
  });

  it("gives subscriptions in days and invitations no value", () => {
    expect(
      redeemValue(t(), record("subscription", 0, { validityDays: 30 }), "zh"),
    ).toEqual({ text: "30 天", tone: "neutral" });
    expect(redeemValue(t(), record("invitation", 0), "zh")).toBeNull();
  });

  it("writes 1 day, not 1 days, in English", () => {
    const en = i18n.getFixedT("en");
    const days = (validityDays: number) =>
      record("subscription", 0, { validityDays });
    expect(redeemValue(en, days(1), "en")).toEqual({
      text: "1 day",
      tone: "neutral",
    });
    expect(redeemValue(en, days(30), "en")).toEqual({
      text: "30 days",
      tone: "neutral",
    });
    // 中文不分单复数
    expect(redeemValue(t(), days(1), "zh")).toEqual({
      text: "1 天",
      tone: "neutral",
    });
  });

  it("still shows a value for an unknown type when there is one", () => {
    expect(redeemValue(t(), record("lottery_prize", 5), "zh")).toEqual({
      text: "+5",
      tone: "gain",
    });
    expect(redeemValue(t(), record("lottery_prize", 0), "zh")).toBeNull();
  });
});

describe("maskRedeemCode", () => {
  it("keeps the first 8 characters", () => {
    expect(maskRedeemCode("ABCDEFGHIJKL")).toBe("ABCDEFGH…");
    expect(maskRedeemCode("ABCDEFGH")).toBe("ABCDEFGH");
    expect(maskRedeemCode("")).toBe("");
  });

  it("does not cut a character in half", () => {
    expect(maskRedeemCode("🎁🎁🎁🎁🎁🎁🎁🎁🎁")).toBe("🎁🎁🎁🎁🎁🎁🎁🎁…");
  });
});

describe("formatRedeemTime", () => {
  const NOW = new Date("2026-06-15T12:00:00Z");
  const WITHOUT_YEAR: Intl.DateTimeFormatOptions = {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  };

  it("leaves out this year and writes other years", () => {
    const thisYear = "2026-03-04T12:00:00Z";
    const lastYear = "2025-03-04T12:00:00Z";
    expect(formatRedeemTime(thisYear, "en-US", NOW)).toBe(
      new Intl.DateTimeFormat("en-US", WITHOUT_YEAR).format(new Date(thisYear)),
    );
    expect(formatRedeemTime(lastYear, "en-US", NOW)).toBe(
      new Intl.DateTimeFormat("en-US", {
        ...WITHOUT_YEAR,
        year: "numeric",
      }).format(new Date(lastYear)),
    );
    expect(formatRedeemTime(lastYear, "en-US", NOW)).toContain("2025");
  });

  it("returns what it cannot read", () => {
    expect(formatRedeemTime("", "zh", NOW)).toBe("");
    expect(formatRedeemTime("yesterday", "zh", NOW)).toBe("yesterday");
  });
});
