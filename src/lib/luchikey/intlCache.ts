/**
 * 有界 LRU 缓存的 Intl 格式化器工具（上限 64 条），避免在列表行/图表刻度/轮询渲染中重复构造
 * `Intl.DateTimeFormat`、`Intl.NumberFormat`、`Intl.RelativeTimeFormat`。
 */
const MAX_INTL_CACHE = 64;

const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>();
const numberFormatCache = new Map<string, Intl.NumberFormat>();
const relativeTimeFormatCache = new Map<string, Intl.RelativeTimeFormat>();

function getBounded<T>(cache: Map<string, T>, key: string, create: () => T): T {
  const hit = cache.get(key);
  if (hit !== undefined) {
    // 刷新 LRU 顺序
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const created = create();
  if (cache.size >= MAX_INTL_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, created);
  return created;
}

export function getCachedDateTimeFormat(
  locale: string | undefined,
  options?: Intl.DateTimeFormatOptions,
  cacheKey?: string,
): Intl.DateTimeFormat {
  const key =
    cacheKey ?? `${locale ?? ""}::${options ? JSON.stringify(options) : ""}`;
  return getBounded(
    dateTimeFormatCache,
    key,
    () => new Intl.DateTimeFormat(locale, options),
  );
}

export function getCachedNumberFormat(
  locale: string | undefined,
  options?: Intl.NumberFormatOptions,
  cacheKey?: string,
): Intl.NumberFormat {
  const key =
    cacheKey ?? `${locale ?? ""}::${options ? JSON.stringify(options) : ""}`;
  return getBounded(
    numberFormatCache,
    key,
    () => new Intl.NumberFormat(locale, options),
  );
}

export function getCachedRelativeTimeFormat(
  locale: string | undefined,
  options?: Intl.RelativeTimeFormatOptions,
  cacheKey?: string,
): Intl.RelativeTimeFormat {
  const key =
    cacheKey ?? `${locale ?? ""}::${options ? JSON.stringify(options) : ""}`;
  return getBounded(
    relativeTimeFormatCache,
    key,
    () => new Intl.RelativeTimeFormat(locale, options),
  );
}
