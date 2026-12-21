/**
 * 解析服务端时区或 UTC 偏移，用于判断首页「今日/近 7 天」口径是否与本机不同。
 */

function parseOffsetText(utcOffset: string | null | undefined): number | null {
  if (!utcOffset) return null;
  const trimmed = utcOffset.trim();
  if (!trimmed) return null;
  if (trimmed === "UTC" || trimmed === "GMT" || trimmed === "Z") return 0;
  const match = /^(?:UTC|GMT)?([+-])(\d{1,2})(?::?(\d{2}))?$/i.exec(trimmed);
  if (!match) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const hours = Number(match[2]);
  const mins = match[3] ? Number(match[3]) : 0;
  if (hours > 14 || mins >= 60) return null;
  return sign * (hours * 60 + mins);
}

const MAX_INTL_CACHE = 64;
const serverDayFormatCache = new Map<string, Intl.DateTimeFormat>();

function getServerDayFormat(tz: string): Intl.DateTimeFormat {
  const cached = serverDayFormatCache.get(tz);
  if (cached) return cached;
  const created = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  if (serverDayFormatCache.size >= MAX_INTL_CACHE) {
    const oldest = serverDayFormatCache.keys().next().value;
    if (oldest !== undefined) serverDayFormatCache.delete(oldest);
  }
  serverDayFormatCache.set(tz, created);
  return created;
}

/** 计算给定 IANA 时区或偏移字符串在 now 时刻相对 UTC 的偏移分钟数；未知返回 null */
export function serverOffsetMinutes(
  timezone: string | null | undefined,
  utcOffset: string | null | undefined,
  now: Date = new Date(),
): number | null {
  const tz = timezone?.trim();
  if (tz) {
    try {
      const parts = getServerDayFormat(tz).formatToParts(now);
      const map: Record<string, number> = {};
      for (const p of parts) {
        if (p.type !== "literal") map[p.type] = Number(p.value);
      }
      if (
        Number.isFinite(map.year) &&
        Number.isFinite(map.month) &&
        Number.isFinite(map.day) &&
        Number.isFinite(map.hour) &&
        Number.isFinite(map.minute) &&
        Number.isFinite(map.second)
      ) {
        const wallUtcMs = Date.UTC(
          map.year,
          map.month - 1,
          map.day,
          map.hour,
          map.minute,
          map.second,
        );
        const nowSecMs = Math.floor(now.getTime() / 1000) * 1000;
        const diffMin = (wallUtcMs - nowSecMs) / 60_000;
        return Math.round(diffMin / 15) * 15;
      }
    } catch {
      // 无效 IANA 时区名：回退到 utcOffset 解析
    }
  }
  return parseOffsetText(utcOffset);
}

/** 格式化偏移分钟数为 UTC+8、UTC+5:30、UTC-3 或 UTC */
export function formatUtcOffset(minutes: number): string {
  if (minutes === 0) return "UTC";
  const sign = minutes > 0 ? "+" : "-";
  const abs = Math.abs(minutes);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  return mins > 0
    ? `UTC${sign}${hours}:${String(mins).padStart(2, "0")}`
    : `UTC${sign}${hours}`;
}
