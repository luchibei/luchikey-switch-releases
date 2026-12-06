import type { TFunction } from "i18next";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";

/** 签到赠送那句话的说法：会员卡上是短句（其中签到赠送 $x），首页用量概览下面是长句 */
export type BonusWording = "card" | "hint";

const WORDING_KEYS: Record<BonusWording, { withDate: string; noDate: string }> =
  {
    card: {
      withDate: "luchikey.home.bonusLine",
      noDate: "luchikey.home.bonusLineNoDate",
    },
    hint: {
      withDate: "luchikey.home.bonusHint",
      noDate: "luchikey.home.bonusHintNoDate",
    },
  };

/** 余额里含的签到赠送（有到期日就带上）；没有赠送时 undefined，不显示 */
export function bonusText(
  t: TFunction,
  stats: RelayDashboardStats,
  locale: string,
  wording: BonusWording = "card",
): string | undefined {
  const bonus = stats.activeTemporaryBalance;
  if (!(bonus > 0)) return undefined;
  const keys = WORDING_KEYS[wording];
  const amount = formatUsd(bonus, locale);
  return stats.temporaryBalanceExpiresAt
    ? t(keys.withDate, {
        amount,
        date: formatDateTime(stats.temporaryBalanceExpiresAt, locale),
      })
    : t(keys.noDate, { amount });
}
