import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { bonusText } from "@/components/luchikey/account/bonusText";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import { formatDateTime } from "@/lib/luchikey/format";

function makeStats(
  partial: Partial<RelayDashboardStats> = {},
): RelayDashboardStats {
  return {
    balance: 128.5,
    availableBalance: 132,
    activeTemporaryBalance: 3.5,
    temporaryBalanceExpiresAt: "2099-11-30T12:00:00Z",
    totalApiKeys: 1,
    activeApiKeys: 1,
    todayRequests: 0,
    todayActualCost: 0,
    totalActualCost: 0,
    ...partial,
  };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("bonusText", () => {
  it("formats active bonus with date and permanent balance in hint", () => {
    const t = i18n.getFixedT("zh");
    const expiresAt = "2099-11-30T12:00:00Z";
    const formatted = formatDateTime(expiresAt, "zh-CN");
    const nowMs = Date.parse("2026-12-05T12:00:00Z");

    expect(bonusText(t, makeStats(), "zh-CN", "card", nowMs)).toBe(
      `其中签到赠送 $3.50，${formatted} 到期`,
    );
    expect(bonusText(t, makeStats(), "zh-CN", "hint", nowMs)).toContain(
      `永久余额 $128.50`,
    );
    expect(bonusText(t, makeStats(), "zh-CN", "hint", nowMs)).toContain(
      formatted,
    );
  });

  it("switches to expired wording when nowMs is past expiresAt", () => {
    const t = i18n.getFixedT("zh");
    const expiresAt = "2026-12-05T10:00:00Z";
    const formatted = formatDateTime(expiresAt, "zh-CN");
    const nowMs = Date.parse("2026-12-05T12:00:00Z");
    const s = makeStats({ temporaryBalanceExpiresAt: expiresAt });

    expect(bonusText(t, s, "zh-CN", "card", nowMs)).toBe(
      `签到赠送已于 ${formatted} 到期`,
    );
    expect(bonusText(t, s, "zh-CN", "hint", nowMs)).toBe(
      `签到赠送 $3.50 已于 ${formatted} 到期，余额更新中`,
    );
  });

  it("returns undefined when activeTemporaryBalance <= 0 and uses no-date wording for invalid date", () => {
    const t = i18n.getFixedT("zh");
    expect(
      bonusText(t, makeStats({ activeTemporaryBalance: 0 }), "zh-CN", "card"),
    ).toBeUndefined();
    expect(
      bonusText(
        t,
        makeStats({ temporaryBalanceExpiresAt: "not-a-date" }),
        "zh-CN",
        "hint",
      ),
    ).toBe(
      "余额含签到赠送 $3.50（按混合比例与本金协同抵扣）；永久余额 $128.50",
    );
  });
});
