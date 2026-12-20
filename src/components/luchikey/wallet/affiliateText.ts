import type { TFunction } from "i18next";
import {
  getCachedDateTimeFormat,
  getCachedNumberFormat,
} from "@/lib/luchikey/intlCache";

/** 返利比例最多保留几位小数 */
const RATE_FRACTION_DIGITS = 2;

/**
 * 返利比例（网关给的是 0–100 的百分数）：最多两位小数、去掉末尾的 0，如 20%、12.5%。
 * 认不出的数当 0。
 */
export function formatRate(percent: number, locale?: string): string {
  const value = Number.isFinite(percent) ? percent : 0;
  return getCachedNumberFormat(
    locale,
    {
      style: "percent",
      maximumFractionDigits: RATE_FRACTION_DIGITS,
    },
    `${locale ?? ""}::pct-${RATE_FRACTION_DIGITS}`,
  ).format(value / 100);
}

/** 发给朋友的分享文案：一句介绍和返利比例，最后一行是邀请链接 */
export function affiliateShareText(
  t: TFunction,
  link: string,
  rate: string,
): string {
  return t("luchikey.affiliate.shareText", { link, rate });
}

/** 邀请好友的注册时间：显示到分钟（本机时区）；解析不了时原样返回 */
export function formatJoinedAt(value: string, locale?: string): string {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return getCachedDateTimeFormat(
    locale,
    {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    },
    `${locale ?? ""}::joined-h23`,
  ).format(ms);
}
