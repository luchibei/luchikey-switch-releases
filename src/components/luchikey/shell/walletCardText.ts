import type { TFunction } from "i18next";
import { formatUsd } from "@/lib/luchikey/format";

const FROZEN_EPSILON = 0.000001;

/** 会员卡副文字：有冻结金额时优先显示冻结提示，否则原样返回签到赠送行 */
export function cardSubline(
  t: TFunction,
  {
    frozen,
    bonusLine,
    locale,
  }: {
    frozen: number | null;
    bonusLine: string | undefined;
    locale: string;
  },
): string | undefined {
  if (frozen !== null && frozen >= FROZEN_EPSILON) {
    return t("luchikey.shell.cardFrozen", {
      amount: formatUsd(frozen, locale),
    });
  }
  return bonusLine;
}
