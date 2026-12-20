/**
 * LuchiKey 版：金额和时间的显示。网关的金额都是美元。
 */

const MAX_INTL_CACHE = 64;

const numberFormatCache = new Map<string, Intl.NumberFormat>();
const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>();

function getCachedNumberFormat(
  key: string,
  create: () => Intl.NumberFormat,
): Intl.NumberFormat {
  const cached = numberFormatCache.get(key);
  if (cached) return cached;
  const created = create();
  if (numberFormatCache.size >= MAX_INTL_CACHE) {
    const oldest = numberFormatCache.keys().next().value;
    if (oldest !== undefined) numberFormatCache.delete(oldest);
  }
  numberFormatCache.set(key, created);
  return created;
}

function getCachedDateTimeFormat(
  key: string,
  create: () => Intl.DateTimeFormat,
): Intl.DateTimeFormat {
  const cached = dateTimeFormatCache.get(key);
  if (cached) return cached;
  const created = create();
  if (dateTimeFormatCache.size >= MAX_INTL_CACHE) {
    const oldest = dateTimeFormatCache.keys().next().value;
    if (oldest !== undefined) dateTimeFormatCache.delete(oldest);
  }
  dateTimeFormatCache.set(key, created);
  return created;
}

/** `$12.34`；不足一分的花费保留到 4 位小数，免得显示成 $0.00 */
export function formatUsd(value: number, locale?: string): string {
  const amount = Number.isFinite(value) ? value : 0;
  const maxDigits = amount !== 0 && Math.abs(amount) < 0.01 ? 4 : 2;
  const key = `usd:${maxDigits}:${locale ?? ""}`;
  return getCachedNumberFormat(
    key,
    () =>
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "USD",
        // 中文环境默认写成 US$，和网站上的 $ 不一致
        currencyDisplay: "narrowSymbol",
        minimumFractionDigits: 2,
        maximumFractionDigits: maxDigits,
      }),
  ).format(amount);
}

export function formatCount(value: number, locale?: string): string {
  const key = `count:${locale ?? ""}`;
  return getCachedNumberFormat(key, () => new Intl.NumberFormat(locale)).format(
    Number.isFinite(value) ? value : 0,
  );
}

/** 网关给的时间（RFC 3339）按本机时区显示日期；认不出的原样返回 */
export function formatDate(value: string, locale?: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const key = `date:${locale ?? ""}`;
  return getCachedDateTimeFormat(
    key,
    () =>
      new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }),
  ).format(date);
}

export function formatDateTime(
  value: string | number,
  locale?: string,
): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const key = `datetime:${locale ?? ""}`;
  return getCachedDateTimeFormat(
    key,
    () =>
      new Intl.DateTimeFormat(locale, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }),
  ).format(date);
}
