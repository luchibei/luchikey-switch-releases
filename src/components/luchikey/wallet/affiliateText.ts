import type { TFunction } from "i18next";

/** 返利比例最多保留几位小数 */
const RATE_FRACTION_DIGITS = 2;

/**
 * 返利比例（网关给的是 0–100 的百分数）：最多两位小数、去掉末尾的 0，如 20%、12.5%。
 * 认不出的数当 0。
 */
export function formatRate(percent: number, locale?: string): string {
  const value = Number.isFinite(percent) ? percent : 0;
  return new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: RATE_FRACTION_DIGITS,
  }).format(value / 100);
}

/** 发给朋友的分享文案：一句介绍和返利比例，最后一行是邀请链接 */
export function affiliateShareText(
  t: TFunction,
  link: string,
  rate: string,
): string {
  return t("luchikey.affiliate.shareText", { link, rate });
}
