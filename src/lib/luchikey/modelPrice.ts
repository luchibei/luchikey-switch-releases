import type {
  ModelPricingDetails,
  ModelTimePricing,
  PricingCurrency,
  PricingGroup,
  PricingInterval,
  PricingModel,
  RelayGroupRates,
  RelayModelPricing,
} from "@/lib/api/relayPricing";

/** 用户该分组的生效基础倍率：个人覆盖优先（含 0 免费），未设置时用分组默认倍率 */
export function resolveBaseRate(
  group: Pick<PricingGroup, "id" | "rateMultiplier" | "userRateMultiplier">,
  groupRates?: RelayGroupRates,
): number {
  const override = groupRates?.[group.id] ?? group.userRateMultiplier;
  if (
    override !== null &&
    override !== undefined &&
    Number.isFinite(override) &&
    override >= 0
  ) {
    return override;
  }
  return Number.isFinite(group.rateMultiplier) && group.rateMultiplier >= 0
    ? group.rateMultiplier
    : 1;
}

/** 格式化倍率，最多 4 位小数并去掉末尾 0 */
export function formatMultiplier(rate: number): string {
  if (!Number.isFinite(rate) || rate < 0) return "1";
  const fixed = rate.toFixed(4);
  return fixed.replace(/\.?0+$/, "") || "0";
}

function parseClockMinutes(hhmm: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 24 || m < 0 || m > 59 || (h === 24 && m > 0)) return null;
  return h * 60 + m;
}

interface ZonedClock {
  minutes: number;
  isWeekend: boolean;
}

function parseUtcOffsetMinutes(utcOffset?: string): number | null {
  if (!utcOffset) return null;
  const match = /^([+-])(\d{1,2}):?(\d{2})?$/.exec(utcOffset.trim());
  if (!match) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const hours = Number(match[2]);
  const mins = Number(match[3] ?? "0");
  return sign * (hours * 60 + mins);
}

function clockInZone(
  now: Date,
  ianaTimezone?: string,
  utcOffsetFallback?: string,
): ZonedClock | null {
  const tz = ianaTimezone?.trim();
  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hour12: false,
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).formatToParts(now);
      const weekday = parts.find((p) => p.type === "weekday")?.value;
      const hRaw = Number(parts.find((p) => p.type === "hour")?.value);
      const mRaw = Number(parts.find((p) => p.type === "minute")?.value);
      if (Number.isFinite(hRaw) && Number.isFinite(mRaw)) {
        const hour = hRaw === 24 ? 0 : hRaw;
        return {
          minutes: hour * 60 + mRaw,
          isWeekend: weekday === "Sat" || weekday === "Sun",
        };
      }
    } catch {
      // 无效 IANA 时区名时回退固定偏移
    }
  }
  const offset = parseUtcOffsetMinutes(utcOffsetFallback);
  if (offset === null) return null;
  const shifted = new Date(now.getTime() + offset * 60_000);
  const day = shifted.getUTCDay();
  return {
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
    isWeekend: day === 0 || day === 6,
  };
}

/** 订阅分组高峰倍率（仅当 subscriptionType !== 'standard' 且 start < end 且服务器时间落入窗口） */
export function resolvePeakMultiplier(
  group: Pick<
    PricingGroup,
    | "subscriptionType"
    | "peakRateEnabled"
    | "peakStart"
    | "peakEnd"
    | "peakRateMultiplier"
  >,
  serverTimezone?: string,
  serverUtcOffset?: string,
  now: Date = new Date(),
): { active: boolean; multiplier: number; known: boolean } {
  const isSubscription = group.subscriptionType !== "standard";
  if (!isSubscription || !group.peakRateEnabled) {
    return { active: false, multiplier: 1, known: true };
  }
  const start = parseClockMinutes(group.peakStart);
  const end = parseClockMinutes(group.peakEnd);
  if (start === null || end === null || start >= end) {
    return { active: false, multiplier: 1, known: true };
  }
  const clock = clockInZone(now, serverTimezone, serverUtcOffset);
  if (!clock) {
    return { active: false, multiplier: 1, known: false };
  }
  const active = clock.minutes >= start && clock.minutes < end;
  const mult =
    active &&
    Number.isFinite(group.peakRateMultiplier) &&
    group.peakRateMultiplier >= 0
      ? group.peakRateMultiplier
      : 1;
  return { active, multiplier: mult, known: true };
}

/** 分时段倍率（按 `timePricing.timezone` 和 `weekdaysOnly` 判定） */
export function resolveTimePricingMultiplier(
  timePricing: ModelTimePricing | null,
  now: Date = new Date(),
): { active: boolean; multiplier: number } {
  if (!timePricing || timePricing.periods.length === 0) {
    return { active: false, multiplier: 1 };
  }
  const clock = clockInZone(now, timePricing.timezone);
  if (!clock) return { active: false, multiplier: 1 };
  if (timePricing.weekdaysOnly && clock.isWeekend) {
    return { active: false, multiplier: 1 };
  }
  for (const period of timePricing.periods) {
    const start = parseClockMinutes(period.startTime);
    const endRaw = parseClockMinutes(period.endTime);
    if (start === null || endRaw === null) continue;
    // "00:00" 作结束时表示 24:00
    const end =
      endRaw === 0 && period.endTime.trim() === "00:00" ? 24 * 60 : endRaw;
    if (start < end && clock.minutes >= start && clock.minutes < end) {
      return {
        active: true,
        multiplier:
          Number.isFinite(period.multiplier) && period.multiplier >= 0
            ? period.multiplier
            : 1,
      };
    }
  }
  return { active: false, multiplier: 1 };
}

export interface EffectiveRates {
  baseRate: number;
  peakMultiplier: number;
  peakActive: boolean;
  peakClockKnown: boolean;
  periodMultiplier: number;
  periodActive: boolean;
  /** 标准基础展示倍率（不含当前实时高峰/时段浮动的静态倍率，供标价主展示） */
  standardRate: number;
  /** 当前实付倍率：token/per_request 用 */
  liveTokenRate: number;
  /** 图片倍率：独立图片倍率优先，不叠加高峰 */
  imageRate: number;
  /** 视频倍率：独立视频倍率优先，不叠加高峰 */
  videoRate: number;
}

export function resolveEffectiveRates(
  group: PricingGroup,
  model: Pick<PricingModel, "pricing" | "timePricing">,
  options?: {
    groupRates?: RelayGroupRates;
    serverTimezone?: string;
    serverUtcOffset?: string;
    now?: Date;
  },
): EffectiveRates {
  const baseRate = resolveBaseRate(group, options?.groupRates);
  const peak = resolvePeakMultiplier(
    group,
    options?.serverTimezone,
    options?.serverUtcOffset,
    options?.now,
  );
  const period = resolveTimePricingMultiplier(model.timePricing, options?.now);
  const imageRate = group.imageRateIndependent
    ? Math.max(0, group.imageRateMultiplier)
    : baseRate;
  const videoRate = group.videoRateIndependent
    ? Math.max(0, group.videoRateMultiplier)
    : baseRate;

  return {
    baseRate,
    peakMultiplier: peak.multiplier,
    peakActive: peak.active,
    peakClockKnown: peak.known,
    periodMultiplier: period.multiplier,
    periodActive: period.active,
    standardRate: baseRate,
    liveTokenRate: baseRate * peak.multiplier * period.multiplier,
    imageRate,
    videoRate,
  };
}

/** 从阶梯配置中解析按当前有效倍率换算后的价格 */
export function resolveIntervalPrices(
  base: ModelPricingDetails,
  interval: PricingInterval,
  rate: number,
): {
  inputPerMillion: number | null;
  outputPerMillion: number | null;
  cacheWritePerMillion: number | null;
  cacheReadPerMillion: number | null;
  perRequest: number | null;
} {
  const resolveToken = (
    absPrice: number | null,
    basePrice: number | null,
    mult: number | null,
  ): number | null => {
    if (absPrice !== null) return absPrice * 1e6 * rate;
    if (basePrice !== null) return basePrice * (mult ?? 1) * 1e6 * rate;
    return null;
  };
  const perRequest =
    interval.perRequestPrice !== null
      ? interval.perRequestPrice * rate
      : base.perRequestPrice !== null
        ? base.perRequestPrice * rate
        : null;
  return {
    inputPerMillion: resolveToken(
      interval.inputPrice,
      base.inputPrice,
      interval.inputMultiplier,
    ),
    outputPerMillion: resolveToken(
      interval.outputPrice,
      base.outputPrice,
      interval.outputMultiplier,
    ),
    cacheWritePerMillion: resolveToken(
      interval.cacheWritePrice,
      base.cacheWritePrice,
      interval.cacheWriteMultiplier,
    ),
    cacheReadPerMillion: resolveToken(
      interval.cacheReadPrice,
      base.cacheReadPrice,
      interval.cacheReadMultiplier,
    ),
    perRequest,
  };
}

export type PriceDisplayCurrency = "USD" | "CNY";

export function canConvertCurrency(
  data: Pick<RelayModelPricing, "usdToCnyRate">,
): boolean {
  return Number.isFinite(data.usdToCnyRate) && data.usdToCnyRate > 0;
}

export function formatModelAmount(
  usdAmount: number,
  currency: PriceDisplayCurrency = "USD",
  usdToCnyRate = 0,
): string {
  if (!Number.isFinite(usdAmount)) return "—";
  const useCny =
    currency === "CNY" && Number.isFinite(usdToCnyRate) && usdToCnyRate > 0;
  const amount = useCny ? usdAmount * usdToCnyRate : usdAmount;
  const abs = Math.abs(amount);
  const maxDigits = abs > 0 && abs < 0.01 ? 6 : 4;
  const sym = useCny ? "¥" : "$";
  if (amount === 0) return `${sym}0.00`;
  const formatted = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDigits,
  }).format(amount);
  // 非 0 的极小金额避免显示成 $0.0000
  if (Number(formatted.replace(/,/g, "")) === 0 && abs > 0) {
    return `<${sym}0.000001`;
  }
  return `${sym}${formatted}`;
}

export function officialDiscountLabel(
  ourInputPerMillion: number | null,
  officialInputPrice: number | null,
  currency: PricingCurrency | null,
  usdToCnyRate: number,
  officialCurrencyCode?: string,
): number | null {
  if (
    ourInputPerMillion === null ||
    officialInputPrice === null ||
    officialInputPrice <= 0
  ) {
    return null;
  }
  const officialPerMillion = officialInputPrice * 1e6;
  const walletUnit =
    currency?.walletUnitValue && currency.walletUnitValue > 0
      ? currency.walletUnitValue
      : 1;
  const walletUsd = ourInputPerMillion * walletUnit;
  const officialCode = (
    officialCurrencyCode ||
    currency?.officialCurrency ||
    "USD"
  ).toUpperCase();
  const officialUsd =
    officialCode === "CNY" && usdToCnyRate > 0
      ? officialPerMillion / usdToCnyRate
      : officialCode === "USD"
        ? officialPerMillion
        : null;
  if (officialUsd === null || officialUsd <= 0) return null;
  const discount = (walletUsd / officialUsd) * 10;
  if (!Number.isFinite(discount) || discount <= 0 || discount >= 9.95)
    return null;
  return Math.round(discount * 10) / 10;
}

/** 判断分组下的某个模型按当前账单口径的最低基准价（用于「按模型」找最划算分组） */
export function primaryComparisonCost(
  group: PricingGroup,
  model: PricingModel,
  groupRates?: RelayGroupRates,
): number {
  const pricing = model.pricing;
  if (!pricing) return Number.POSITIVE_INFINITY;
  const rate = resolveBaseRate(group, groupRates);
  if (
    pricing.billingMode === "per_request" &&
    pricing.perRequestPrice !== null
  ) {
    return pricing.perRequestPrice * rate;
  }
  if (pricing.billingMode === "image") {
    const base =
      pricing.imageOutputPrice ??
      pricing.imageInputPrice ??
      pricing.perRequestPrice;
    const imgRate = group.imageRateIndependent
      ? Math.max(0, group.imageRateMultiplier)
      : rate;
    return base !== null ? base * imgRate : Number.POSITIVE_INFINITY;
  }
  if (pricing.billingMode === "video") {
    const base = pricing.perRequestPrice ?? pricing.outputPrice;
    const vidRate = group.videoRateIndependent
      ? Math.max(0, group.videoRateMultiplier)
      : rate;
    return base !== null ? base * vidRate : Number.POSITIVE_INFINITY;
  }
  if (pricing.inputPrice !== null) return pricing.inputPrice * 1e6 * rate;
  if (pricing.outputPrice !== null) return pricing.outputPrice * 1e6 * rate;
  return Number.POSITIVE_INFINITY;
}
