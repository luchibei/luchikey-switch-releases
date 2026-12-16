import type { CheckinStatus } from "@/lib/api/relayCheckin";
import { CHECKIN_MILESTONES } from "./wheel";

export type CheckinRecord = CheckinStatus["weekRecords"][number];

export interface MilestoneState {
  days: number;
  reward: number;
  claimed: boolean;
  isNext: boolean;
  progress: number;
}

export interface WeekSlot {
  date: string;
  /** 1 = 周一 ... 7 = 周日 */
  weekdayIndex: number;
  record: CheckinRecord | null;
  isToday: boolean;
  isFuture: boolean;
}

export interface CalendarCell {
  date: string;
  day: number;
  signed: boolean;
  isToday: boolean;
}

function parseUtcDate(yyyyMmDd: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMmDd.slice(0, 10));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return new Date(Date.UTC(year, month - 1, day));
}

function toIsoDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addUtcDays(date: Date, days: number): Date {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() + days,
    ),
  );
}

/** 根据 claimedMilestones（若后端未提供则回退 totalDays）计算三档里程碑状态 */
export function milestoneStates(
  status: Pick<
    CheckinStatus,
    "totalDays" | "nextMilestoneDays" | "claimedMilestones"
  >,
): MilestoneState[] {
  const claimedSet = status.claimedMilestones
    ? new Set(status.claimedMilestones)
    : null;
  return CHECKIN_MILESTONES.map((m) => {
    const claimed = claimedSet
      ? claimedSet.has(m.days) || status.totalDays >= m.days
      : status.totalDays >= m.days;
    const isNext = !claimed && m.days === status.nextMilestoneDays;
    return {
      days: m.days,
      reward: m.reward,
      claimed,
      isNext,
      progress: Math.min(status.totalDays, m.days),
    };
  });
}

/** 按服务端日期用 UTC 算出周一到周日 7 格足迹 */
export function weekSlots(
  currentDate: string,
  weekRecords: readonly CheckinRecord[],
): WeekSlot[] {
  const today = parseUtcDate(currentDate);
  if (!today) return [];
  // getUTCDay: 0=日..6=六 → 1=一..7=日
  const utcDay = today.getUTCDay();
  const todayWeekday = utcDay === 0 ? 7 : utcDay;
  const monday = addUtcDays(today, -(todayWeekday - 1));
  const recordByDate = new Map<string, CheckinRecord>();
  for (const rec of weekRecords) {
    recordByDate.set(rec.signedDate.slice(0, 10), rec);
  }
  const todayStr = toIsoDate(today);
  const slots: WeekSlot[] = [];
  for (let i = 0; i < 7; i += 1) {
    const d = addUtcDays(monday, i);
    const dateStr = toIsoDate(d);
    slots.push({
      date: dateStr,
      weekdayIndex: i + 1,
      record: recordByDate.get(dateStr) ?? null,
      isToday: dateStr === todayStr,
      isFuture: dateStr > todayStr,
    });
  }
  return slots;
}

export function weekTotal(weekRecords: readonly CheckinRecord[]): number {
  return weekRecords.reduce((sum, rec) => sum + rec.totalReward, 0);
}

export function weekRange(
  slots: readonly WeekSlot[],
): { from: string; to: string } | null {
  if (slots.length === 0) return null;
  const fmt = (iso: string) => iso.slice(5).replace("-", "/");
  return {
    from: fmt(slots[0].date),
    to: fmt(slots[slots.length - 1].date),
  };
}

/** 构建当月周一开头的签到日历网格，并统计本月去重已签天数 */
export function monthCalendar(
  currentDate: string,
  monthDates: readonly string[] | undefined,
  weekRecords: readonly CheckinRecord[],
): {
  monthLabel: (locale: string) => string;
  weeks: Array<Array<CalendarCell | null>>;
  signedCount: number;
} {
  const today = parseUtcDate(currentDate) ?? new Date();
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}-`;
  const todayStr = toIsoDate(today);

  const signedSet = new Set<string>();
  for (const d of monthDates ?? []) {
    const dayStr = d.slice(0, 10);
    if (dayStr.startsWith(monthPrefix)) signedSet.add(dayStr);
  }
  for (const r of weekRecords) {
    const dayStr = r.signedDate.slice(0, 10);
    if (dayStr.startsWith(monthPrefix)) signedSet.add(dayStr);
  }

  const firstDay = new Date(Date.UTC(year, month, 1));
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const firstWeekday = firstDay.getUTCDay() === 0 ? 7 : firstDay.getUTCDay();

  const weeks: Array<Array<CalendarCell | null>> = [];
  let currentWeek: Array<CalendarCell | null> = Array(firstWeekday - 1).fill(
    null,
  );
  for (let day = 1; day <= daysInMonth; day += 1) {
    const dateStr = `${monthPrefix}${String(day).padStart(2, "0")}`;
    currentWeek.push({
      date: dateStr,
      day,
      signed: signedSet.has(dateStr),
      isToday: dateStr === todayStr,
    });
    if (currentWeek.length === 7) {
      weeks.push(currentWeek);
      currentWeek = [];
    }
  }
  if (currentWeek.length > 0) {
    while (currentWeek.length < 7) currentWeek.push(null);
    weeks.push(currentWeek);
  }

  const monthLabel = (locale: string) =>
    new Intl.DateTimeFormat(locale, {
      timeZone: "UTC",
      year: "numeric",
      month: "long",
    }).format(firstDay);

  return { monthLabel, weeks, signedCount: signedSet.size };
}

/** 固定按北京时间（Asia/Shanghai）格式化到期时间到分钟 */
export function formatBeijingExpiry(
  value: string,
  locale: string,
): { formatted: string; isBeijing: boolean } {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return { formatted: value, isBeijing: false };
  }
  const formatted = new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return { formatted, isBeijing: true };
}
