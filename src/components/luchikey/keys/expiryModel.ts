export const EXPIRY_PRESETS = [7, 30, 90] as const;
export const MAX_EXPIRY_DAYS = 3650;
const DAY_MS = 86_400_000;

const pad = (value: number) => String(value).padStart(2, "0");

/** ISO / RFC3339 → 本机 `datetime-local` 值 (`YYYY-MM-DDTHH:mm`)；认不出时空串 */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 本机 `datetime-local` (`YYYY-MM-DDTHH:mm`) → UTC ISO；不是真实日期时间时 null */
export function fromLocalInput(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  const same =
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day &&
    date.getHours() === hour &&
    date.getMinutes() === minute;
  return same ? date.toISOString() : null;
}

/** 以 max(现在, 当前到期) 为起点延长 days 天，返回 ISO（与网页 setExpirationDays 一致） */
export function extendFrom(
  currentIso: string | null | undefined,
  days: number,
  now = Date.now(),
): string {
  const parsed = currentIso ? Date.parse(currentIso) : Number.NaN;
  const base = Number.isFinite(parsed) ? Math.max(now, parsed) : now;
  return new Date(base + days * DAY_MS).toISOString();
}

/** 目标时间距现在还有多少整天（向上取整，限制在 1–3650） */
export function daysUntil(targetIso: string, now = Date.now()): number {
  const parsed = Date.parse(targetIso);
  if (!Number.isFinite(parsed) || parsed <= now) return 1;
  return Math.min(
    MAX_EXPIRY_DAYS,
    Math.max(1, Math.ceil((parsed - now) / DAY_MS)),
  );
}

/** 格式化到期时间：卡面用短格式（同年 MM/DD HH:mm，跨年 YYYY/MM/DD），详情/悬停用完整 YYYY/MM/DD HH:mm */
export function formatExpiryDisplay(
  iso: string,
  now = Date.now(),
): { short: string; full: string; expired: boolean } | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const nowDate = new Date(now);
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());
  const full = `${yyyy}/${mm}/${dd} ${hh}:${min}`;
  const short =
    yyyy === nowDate.getFullYear()
      ? `${mm}/${dd} ${hh}:${min}`
      : `${yyyy}/${mm}/${dd}`;
  return {
    short,
    full,
    expired: date.getTime() <= now,
  };
}
