/**
 * 用量页的时间段：快捷范围（今天、近 7 天……）换成本机日期或精确时间窗。
 * 常规日期范围是本机的 `YYYY-MM-DD`，结束日包含当天（网关按 `timezone` 解释）。
 * `24h` 发送精确滚动 24 小时 RFC3339 时间戳（`now - 24h` 到 `now`），与网页控制台对齐。
 */

export const USAGE_RANGES = [
  "today",
  "24h",
  "yesterday",
  "7d",
  "14d",
  "30d",
  "thisMonth",
  "lastMonth",
  "custom",
] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];
export type PresetRange = Exclude<UsageRange, "custom">;

export interface DateSpan {
  startDate: string;
  endDate: string;
}

/** 自定义时段最长多少天（网关不限；太长的查询又慢又吃限流额度） */
export const MAX_SPAN_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const RFC3339_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const pad = (value: number) => String(value).padStart(2, "0");

/** 本机日期 `YYYY-MM-DD` */
export function localDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 是否为 RFC3339 时间戳（例如 `2026-11-24T07:30:00.000Z`） */
export function isRfc3339Timestamp(value: string): boolean {
  return RFC3339_PATTERN.test(value) && Number.isFinite(Date.parse(value));
}

/** 将可能包含 RFC3339 时间戳的 span 规范化为本机日历日 `YYYY-MM-DD`（用于日期选择器、文件名、按天补桶） */
export function localDaySpan(span: DateSpan): DateSpan {
  const normalize = (value: string) => {
    if (DATE_PATTERN.test(value)) return value;
    if (isRfc3339Timestamp(value)) return localDay(new Date(value));
    return value;
  };
  return {
    startDate: normalize(span.startDate),
    endDate: normalize(span.endDate),
  };
}

/** `YYYY-MM-DD` → 那天本机 0 点；不是真实日期时 null */
export function parseDay(day: string): Date | null {
  const match = DATE_PATTERN.exec(day);
  if (!match) return null;
  const [year, month, date] = match.slice(1).map(Number);
  const value = new Date(year, month - 1, date);
  const real =
    value.getFullYear() === year &&
    value.getMonth() === month - 1 &&
    value.getDate() === date;
  return real ? value : null;
}

/** 从 `date` 往前（负数）或往后挪几天，按日历日算（不受夏令时影响） */
function shiftDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** 快捷范围对应的日期（含今天的范围都到今天为止） */
export function spanFor(range: PresetRange, now: Date): DateSpan {
  const today = shiftDays(now, 0);
  switch (range) {
    case "today":
      return { startDate: localDay(today), endDate: localDay(today) };
    case "24h": {
      const endMs = now.getTime();
      return {
        startDate: new Date(endMs - DAY_MS).toISOString(),
        endDate: new Date(endMs).toISOString(),
      };
    }
    case "yesterday": {
      const yesterday = shiftDays(today, -1);
      return { startDate: localDay(yesterday), endDate: localDay(yesterday) };
    }
    case "7d":
    case "14d":
    case "30d": {
      const days = Number.parseInt(range, 10);
      return {
        startDate: localDay(shiftDays(today, -(days - 1))),
        endDate: localDay(today),
      };
    }
    case "thisMonth":
      return {
        startDate: localDay(new Date(today.getFullYear(), today.getMonth(), 1)),
        endDate: localDay(today),
      };
    case "lastMonth":
      return {
        startDate: localDay(
          new Date(today.getFullYear(), today.getMonth() - 1, 1),
        ),
        endDate: localDay(new Date(today.getFullYear(), today.getMonth(), 0)),
      };
  }
}

/** 一共几天（含两头，支持 `YYYY-MM-DD` 与 RFC3339 精确时间窗）；日期不对时 0 */
export function spanDays(span: DateSpan): number {
  const start = parseDay(span.startDate);
  const end = parseDay(span.endDate);
  if (start && end) {
    // 按 UTC 的日历日相减，夏令时那天不会多算或少算
    const days =
      Math.round(
        (Date.UTC(end.getFullYear(), end.getMonth(), end.getDate()) -
          Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())) /
          DAY_MS,
      ) + 1;
    return Math.max(0, days);
  }
  const startMs = isRfc3339Timestamp(span.startDate)
    ? Date.parse(span.startDate)
    : start
      ? start.getTime()
      : Number.NaN;
  const endMs = isRfc3339Timestamp(span.endDate)
    ? Date.parse(span.endDate)
    : end
      ? end.getTime()
      : Number.NaN;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return 0;
  }
  return Math.max(1, Math.ceil((endMs - startMs) / DAY_MS));
}

export type SpanProblem = "badDate" | "endBeforeStart" | "future" | "tooLong";

/** 自定义时段对不对：真实日期、开始不晚于结束、不晚于今天、最长 366 天 */
export function spanProblem(span: DateSpan, now: Date): SpanProblem | null {
  const start = parseDay(span.startDate);
  const end = parseDay(span.endDate);
  if (!start || !end) return "badDate";
  if (start > end) return "endBeforeStart";
  if (end > shiftDays(now, 0)) return "future";
  if (spanDays(span) > MAX_SPAN_DAYS) return "tooLong";
  return null;
}

/** 两天以内（含今天、昨天、近 24 小时）按小时看趋势，再长按天（和网页控制台一样） */
export function granularityFor(span: DateSpan): "hour" | "day" {
  return spanDays(span) <= 2 ? "hour" : "day";
}

/** 本机的 IANA 时区；取不到时 UTC */
export function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
