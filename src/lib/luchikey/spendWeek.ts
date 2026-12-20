/**
 * 首页「近 7 天花费」图的数据。
 *
 * 网关 `GET /usage/dashboard/trend` 按天给花费，日期按网关自己的时区（和「今日花费」用的是同一个），
 * 没有用量的日子不给。这里不按本机日期推算，而是从网关回给的「今天」（end_date）往前数 7 天，
 * 缺的日子补 0：本机时区和网关不同（比如在国外）时，「今天」那根柱子照样和「今日花费」对得上。
 */

/** 画几天 */
export const SPEND_WEEK_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
/** 刻度的「整」步长（乘 10 的幂）；顶上一条线 = 两步 */
const NICE_STEPS = [1, 2, 2.5, 5, 10] as const;
/** 一周都没花钱时的刻度（$0、$0.5、$1，柱子都贴底） */
const EMPTY_SCALE: SpendScale = { top: 1, ticks: [0, 0.5, 1] };
/**
 * 图顶最低一美分：再小的话刻度要写到小数点后五六位（$0.00005），四位小数写不下，几条线都成了
 * 「$0」，柱子却画满。不到一分钱的一周画成贴底的细柱，和金额「$0.00」也对得上。
 */
const MIN_TOP = 0.01;
const MIN_SCALE: SpendScale = {
  top: MIN_TOP,
  ticks: [0, MIN_TOP / 2, MIN_TOP],
};

export interface SpendPoint {
  /** 网关时区的日期，`YYYY-MM-DD` */
  date: string;
  /** 这一天实际扣的钱（美元） */
  actualCost: number;
}

export interface SpendDay {
  date: string;
  cost: number;
  isToday: boolean;
}

export interface SpendWeek {
  /** 从早到晚 7 天，最后一天是网关的「今天」 */
  days: SpendDay[];
  total: number;
}

export interface SpendScale {
  /** 图顶对应的金额 */
  top: number;
  /** 横线的位置：0、一半、顶 */
  ticks: number[];
}

/** `YYYY-MM-DD` → 那天 0 点的 UTC 毫秒数；不是真实日期（如 2 月 30 日）时返回 null */
function parseDay(date: string): number | null {
  const match = DATE_PATTERN.exec(date);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const time = Date.UTC(year, month - 1, day);
  const parsed = new Date(time);
  const sameDay =
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day;
  return sameDay ? time : null;
}

function formatDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/** 同一天出现几次就加起来；不是有限数或者是负数的金额不算 */
function costsByDate(points: readonly SpendPoint[]): Map<string, number> {
  const byDate = new Map<string, number>();
  for (const { date, actualCost } of points) {
    if (!Number.isFinite(actualCost) || actualCost < 0) continue;
    byDate.set(date, (byDate.get(date) ?? 0) + actualCost);
  }
  return byDate;
}

/** 以网关的「今天」结尾的 7 天；认不出网关给的日期时返回 null（不画图） */
export function buildSpendWeek(
  points: readonly SpendPoint[],
  endDate: string,
): SpendWeek | null {
  const end = parseDay(endDate);
  if (end === null) return null;
  const costs = costsByDate(points);
  const days = Array.from({ length: SPEND_WEEK_DAYS }, (_, index) => {
    const back = SPEND_WEEK_DAYS - 1 - index;
    const date = formatDay(end - back * DAY_MS);
    return { date, cost: costs.get(date) ?? 0, isToday: back === 0 };
  });
  const total = days.reduce((sum, day) => sum + day.cost, 0);
  return { days, total };
}

/** 10 的整数次幂乘一个步长；负幂用除法，免得 0.1 × 2.5 这类乘法带出尾数 */
function scaled(step: number, magnitude: number): number {
  return magnitude >= 0 ? step * 10 ** magnitude : step / 10 ** -magnitude;
}

/** 纵轴：顶 = 两个「整」步长，刚好不低于最高的柱子（8.9 → $10，中间一条 $5） */
export function niceScale(max: number): SpendScale {
  if (!Number.isFinite(max) || max <= 0) return EMPTY_SCALE;
  if (max <= MIN_TOP) return MIN_SCALE;
  const half = max / 2;
  const magnitude = Math.floor(Math.log10(half));
  const step =
    NICE_STEPS.map((candidate) => scaled(candidate, magnitude)).find(
      (candidate) => candidate >= half,
    ) ?? scaled(NICE_STEPS[NICE_STEPS.length - 1], magnitude);
  const top = step * 2;
  return { top, ticks: [0, step, top] };
}

const MAX_INTL_CACHE = 64;
const tickFormatCache = new Map<string, Intl.NumberFormat>();

function getTickFormat(locale?: string): Intl.NumberFormat {
  const key = locale ?? "";
  const cached = tickFormatCache.get(key);
  if (cached) return cached;
  const created = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 0,
    maximumFractionDigits: 4,
  });
  if (tickFormatCache.size >= MAX_INTL_CACHE) {
    const oldest = tickFormatCache.keys().next().value;
    if (oldest !== undefined) tickFormatCache.delete(oldest);
  }
  tickFormatCache.set(key, created);
  return created;
}

/** 纵轴上的金额：去掉多余的 0（$5、$2.5、$0.25） */
export function formatTick(value: number, locale?: string): string {
  return getTickFormat(locale).format(value);
}
