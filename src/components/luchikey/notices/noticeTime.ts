import type { TFunction } from "i18next";
import {
  getCachedDateTimeFormat,
  getCachedRelativeTimeFormat,
} from "@/lib/luchikey/intlCache";

/**
 * 公告的时间：一周以内写「刚刚」「25 分钟前」「3 小时前」「昨天」，再早的写日期；
 * 完整的日期时间放在悬停提示和详情里。
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** 几天以内写「N 天前」 */
const RELATIVE_DAYS = 7;

function parse(value: string): Date | null {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? date : null;
}

function startOfDay(date: Date): number {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

function format(
  value: string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): string {
  const date = parse(value);
  if (!date) return value;
  try {
    return getCachedDateTimeFormat(locale, options).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ");
  }
}

/** 2026/11/25 */
export function formatNoticeDate(value: string, locale: string): string {
  return format(value, locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

/** 2026/11/25 14:30 */
export function formatNoticeDateTime(value: string, locale: string): string {
  return format(value, locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** 一周以内的相对时间（「刚刚」「3 小时前」「昨天」）；再早的、认不出的是 null */
export function relativeNoticeTime(
  value: string,
  locale: string,
  t: TFunction,
  now: number = Date.now(),
): string | null {
  const date = parse(value);
  if (!date) return null;
  const elapsed = now - date.getTime();
  // 本机时钟比网关慢一点时也算「刚刚」
  if (elapsed < MINUTE_MS) return t("luchikey.notices.justNow");
  const days = Math.round(
    (startOfDay(new Date(now)) - startOfDay(date)) / DAY_MS,
  );
  if (elapsed >= DAY_MS && days > RELATIVE_DAYS) return null;
  try {
    const relative = getCachedRelativeTimeFormat(
      locale,
      { numeric: "auto" },
      `${locale}::auto`,
    );
    if (elapsed < HOUR_MS) {
      return relative.format(-Math.floor(elapsed / MINUTE_MS), "minute");
    }
    if (elapsed < DAY_MS) {
      return relative.format(-Math.floor(elapsed / HOUR_MS), "hour");
    }
    return relative.format(-Math.max(1, days), "day");
  } catch {
    return null;
  }
}

/** 列表里的时间：近的写相对时间，远的写日期；认不出的原样返回 */
export function noticeTimeLabel(
  value: string,
  locale: string,
  t: TFunction,
  now: number = Date.now(),
): string {
  return (
    relativeNoticeTime(value, locale, t, now) ?? formatNoticeDate(value, locale)
  );
}
