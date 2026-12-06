import type { TFunction } from "i18next";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";

/** 签到赠送那句话的说法：会员卡上是短句（其中签到赠送 $x），首页用量概览下面是长句 */
export type BonusWording = "card" | "hint";
export type BonusStatus = "active" | "expired" | "none";

const WORDING_KEYS: Record<
  BonusWording,
  { withDate: string; noDate: string; expired: string }
> = {
  card: {
    withDate: "luchikey.home.bonusLine",
    noDate: "luchikey.home.bonusLineNoDate",
    expired: "luchikey.dashboard.bonusExpiredLine",
  },
  hint: {
    withDate: "luchikey.dashboard.bonusHint",
    noDate: "luchikey.dashboard.bonusHintNoDate",
    expired: "luchikey.dashboard.bonusExpiredHint",
  },
};

/** 判断当前签到赠送状态；到期时间无法解析时视为不过期 */
export function bonusStatus(
  stats: RelayDashboardStats,
  nowMs: number = Date.now(),
): BonusStatus {
  if (!(stats.activeTemporaryBalance > 0)) return "none";
  if (stats.temporaryBalanceExpiresAt) {
    const expiresMs = Date.parse(stats.temporaryBalanceExpiresAt);
    if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
      return "expired";
    }
  }
  return "active";
}

/** 余额里含的签到赠送（有到期时间就带上，到期后切为过渡提示）；没有赠送时 undefined */
export function bonusText(
  t: TFunction,
  stats: RelayDashboardStats,
  locale: string,
  wording: BonusWording = "card",
  nowMs: number = Date.now(),
): string | undefined {
  const status = bonusStatus(stats, nowMs);
  if (status === "none") return undefined;

  const keys = WORDING_KEYS[wording];
  const amount = formatUsd(stats.activeTemporaryBalance, locale);
  const expiresAt = stats.temporaryBalanceExpiresAt;
  const expiresMs = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  const validDate = Boolean(expiresAt && Number.isFinite(expiresMs));

  if (status === "expired" && expiresAt) {
    return t(keys.expired, {
      amount,
      date: formatDateTime(expiresAt, locale),
    });
  }

  const permanent = formatUsd(stats.balance, locale);
  return validDate && expiresAt
    ? t(keys.withDate, {
        amount,
        date: formatDateTime(expiresAt, locale),
        permanent,
      })
    : t(keys.noDate, { amount, permanent });
}
