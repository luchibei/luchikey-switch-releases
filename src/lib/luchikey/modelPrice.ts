import type {
  ModelPricingDetails,
  ModelTimePricing,
  OfficialPricingDetails,
  PricingCurrency,
  PricingGroup,
  PricingInterval,
  PricingModel,
  RelayGroupRates,
} from "@/lib/api/relayPricing";
import { billingRateFor, resolveMediaTiers } from "./priceTiers";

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
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(hhmm.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = Number(match[3] ?? "0");
  if (
    h < 0 ||
    h > 24 ||
    m < 0 ||
    m > 59 ||
    s < 0 ||
    s > 59 ||
    (h === 24 && (m > 0 || s > 0))
  ) {
    return null;
  }
  return h * 60 + m + s / 60;
}

/** 判断两个 HH:mm / HH:mm:ss 时间构成的窗口是否为可解析的有效高峰时段 */
export function isValidPeakWindow(
  peakStart?: string | null,
  peakEnd?: string | null,
): boolean {
  if (!peakStart || !peakEnd) return false;
  return (
    parseClockMinutes(peakStart) !== null && parseClockMinutes(peakEnd) !== null
  );
}

function isClockInWindow(
  startMinutes: number,
  endMinutes: number,
  nowMinutes: number,
): boolean {
  if (startMinutes === endMinutes) return true;
  if (startMinutes < endMinutes) {
    return nowMinutes >= startMinutes && nowMinutes < endMinutes;
  }
  return nowMinutes >= startMinutes || nowMinutes < endMinutes;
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
  if (hours > 14 || mins > 59 || (hours === 14 && mins > 0)) return null;
  return sign * (hours * 60 + mins);
}

const MAX_INTL_CACHE = 64;
const zonedClockFormatCache = new Map<string, Intl.DateTimeFormat>();
const scaledNumberFormatCache = new Map<number, Intl.NumberFormat>();

function getZonedClockFormat(tz: string): Intl.DateTimeFormat {
  const cached = zonedClockFormatCache.get(tz);
  if (cached) return cached;
  const created = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour12: false,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  if (zonedClockFormatCache.size >= MAX_INTL_CACHE) {
    const oldest = zonedClockFormatCache.keys().next().value;
    if (oldest !== undefined) zonedClockFormatCache.delete(oldest);
  }
  zonedClockFormatCache.set(tz, created);
  return created;
}

function getScaledNumberFormat(maxDigits: number): Intl.NumberFormat {
  const cached = scaledNumberFormatCache.get(maxDigits);
  if (cached) return cached;
  const created = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDigits,
  });
  if (scaledNumberFormatCache.size >= MAX_INTL_CACHE) {
    const oldest = scaledNumberFormatCache.keys().next().value;
    if (oldest !== undefined) scaledNumberFormatCache.delete(oldest);
  }
  scaledNumberFormatCache.set(maxDigits, created);
  return created;
}

function clockInZone(
  now: Date,
  ianaTimezone?: string,
  utcOffsetFallback?: string,
): ZonedClock | null {
  const tz = ianaTimezone?.trim();
  if (tz) {
    try {
      const parts = getZonedClockFormat(tz).formatToParts(now);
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

/** 订阅分组高峰倍率（支持常规 [start, end) 与跨午夜窗口） */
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
  const endRaw = parseClockMinutes(group.peakEnd);
  if (start === null || endRaw === null) {
    return { active: false, multiplier: 1, known: true };
  }
  const end =
    endRaw === 0 && /^0{1,2}:00(?::00)?$/.test(group.peakEnd.trim())
      ? 24 * 60
      : endRaw;
  const clock = clockInZone(now, serverTimezone, serverUtcOffset);
  if (!clock) {
    return { active: false, multiplier: 1, known: false };
  }
  const active = isClockInWindow(start, end, clock.minutes);
  const mult =
    active &&
    Number.isFinite(group.peakRateMultiplier) &&
    group.peakRateMultiplier >= 0
      ? group.peakRateMultiplier
      : 1;
  return { active, multiplier: mult, known: true };
}

/** 分时段倍率（优先使用 `timePricing.timezone`，缺失时回退服务器时区） */
export function resolveTimePricingMultiplier(
  timePricing: ModelTimePricing | null,
  now: Date = new Date(),
  serverTimezone?: string,
  serverUtcOffset?: string,
): { active: boolean; multiplier: number } {
  if (!timePricing || timePricing.periods.length === 0) {
    return { active: false, multiplier: 1 };
  }
  const ownTz = timePricing.timezone?.trim();
  const clock = clockInZone(
    now,
    ownTz || serverTimezone,
    ownTz ? undefined : serverUtcOffset,
  );
  if (!clock) return { active: false, multiplier: 1 };
  if (timePricing.weekdaysOnly && clock.isWeekend) {
    return { active: false, multiplier: 1 };
  }
  for (const period of timePricing.periods) {
    const start = parseClockMinutes(period.startTime);
    const endRaw = parseClockMinutes(period.endTime);
    if (start === null || endRaw === null) continue;
    // "00:00" / "00:00:00" 作结束时表示 24:00
    const end =
      endRaw === 0 && /^0{1,2}:00(?::00)?$/.test(period.endTime.trim())
        ? 24 * 60
        : endRaw;
    if (isClockInWindow(start, end, clock.minutes)) {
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

export interface EffectiveRateOptions {
  groupRates?: RelayGroupRates;
  serverTimezone?: string;
  serverUtcOffset?: string;
  now?: Date;
}

export function resolveEffectiveRates(
  group: PricingGroup,
  model: Pick<PricingModel, "pricing" | "timePricing">,
  options?: EffectiveRateOptions,
): EffectiveRates {
  const baseRate = resolveBaseRate(group, options?.groupRates);
  const peak = resolvePeakMultiplier(
    group,
    options?.serverTimezone,
    options?.serverUtcOffset,
    options?.now,
  );
  const period = resolveTimePricingMultiplier(
    model.timePricing,
    options?.now,
    options?.serverTimezone,
    options?.serverUtcOffset,
  );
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

export type TokenPriceBase = Pick<
  ModelPricingDetails,
  | "inputPrice"
  | "outputPrice"
  | "cacheWritePrice"
  | "cacheWrite1hPrice"
  | "cacheWrite12hPrice"
  | "cacheReadPrice"
> & { perRequestPrice?: number | null };

/** 从阶梯配置中解析按当前有效倍率换算后的价格 */
export function resolveIntervalPrices(
  base: TokenPriceBase,
  interval: PricingInterval,
  rate: number,
): {
  inputPerMillion: number | null;
  outputPerMillion: number | null;
  cacheWritePerMillion: number | null;
  cacheWrite1hPerMillion: number | null;
  cacheWrite12hPerMillion: number | null;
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
  const basePerRequest = base.perRequestPrice ?? null;
  const perRequest =
    interval.perRequestPrice !== null
      ? interval.perRequestPrice * rate
      : basePerRequest !== null
        ? basePerRequest * rate
        : null;
  const cacheWrite1hPerMillion =
    interval.cacheWrite1hPrice !== null
      ? interval.cacheWrite1hPrice * 1e6 * rate
      : base.cacheWrite1hPrice === null
        ? null
        : interval.cacheWritePrice !== null
          ? interval.cacheWritePrice * 1e6 * rate
          : base.cacheWrite1hPrice *
            (interval.cacheWriteMultiplier ?? 1) *
            1e6 *
            rate;
  const cacheWrite12hPerMillion =
    interval.cacheWrite12hPrice !== null
      ? interval.cacheWrite12hPrice * 1e6 * rate
      : base.cacheWrite12hPrice === null
        ? null
        : interval.cacheWritePrice !== null
          ? interval.cacheWritePrice * 1e6 * rate
          : base.cacheWrite12hPrice *
            (interval.cacheWriteMultiplier ?? 1) *
            1e6 *
            rate;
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
    cacheWrite1hPerMillion,
    cacheWrite12hPerMillion,
    cacheReadPerMillion: resolveToken(
      interval.cacheReadPrice,
      base.cacheReadPrice,
      interval.cacheReadMultiplier,
    ),
    perRequest,
  };
}

export interface ComparisonPricing {
  pricing: OfficialPricingDetails | null;
  longContextBasis: string | null;
  isDefaultPricing: boolean;
}

/**
 * 解析用于对比原价与计算折扣的基准价：
 * Model Plaza V2 刻意清空 `officialPricing` 并下发 `defaultPricing`，优先使用 `defaultPricing`，
 * 兼容 V1 回退 `officialPricing`。
 */
export function resolveComparisonPricing(
  model: Pick<
    PricingModel,
    | "defaultPricing"
    | "defaultLongContextBasis"
    | "officialPricing"
    | "longContextBasis"
  >,
): ComparisonPricing {
  if (model.defaultPricing) {
    return {
      pricing: model.defaultPricing,
      longContextBasis: model.defaultLongContextBasis ?? null,
      isDefaultPricing: true,
    };
  }
  return {
    pricing: model.officialPricing ?? null,
    longContextBasis: model.longContextBasis ?? null,
    isDefaultPricing: false,
  };
}

export type BasePriceMultiplierField =
  | "input"
  | "output"
  | "cacheWrite"
  | "cacheRead";

export interface BasePriceAdjustment {
  field: BasePriceMultiplierField;
  multiplier: number;
}

/** 检测模型通道基础价相对默认/官方基准价是否单独调价（「独立定价」） */
export function resolveBasePriceMultipliers(
  model: Pick<PricingModel, "pricing" | "defaultPricing" | "officialPricing">,
): BasePriceAdjustment[] {
  const pricing = model.pricing;
  const baseline = model.defaultPricing ?? model.officialPricing;
  if (!pricing || !baseline || pricing.billingMode !== "token") return [];
  const pairs: readonly [
    BasePriceMultiplierField,
    number | null,
    number | null,
  ][] = [
    ["input", pricing.inputPrice, baseline.inputPrice],
    ["output", pricing.outputPrice, baseline.outputPrice],
    ["cacheWrite", pricing.cacheWritePrice, baseline.cacheWritePrice],
    ["cacheRead", pricing.cacheReadPrice, baseline.cacheReadPrice],
  ];
  const diffs: BasePriceAdjustment[] = [];
  for (const [field, current, base] of pairs) {
    if (
      current === null ||
      base === null ||
      !Number.isFinite(current) ||
      !Number.isFinite(base) ||
      base <= 0
    ) {
      continue;
    }
    const ratio = current / base;
    if (Number.isFinite(ratio) && ratio > 0 && Math.abs(ratio - 1) >= 0.005) {
      diffs.push({ field, multiplier: ratio });
    }
  }
  return diffs;
}

export type PriceDisplayCurrency = "USD" | "CNY";

export function normalizePriceCurrency(
  code?: string | null,
): PriceDisplayCurrency {
  return code?.trim().toUpperCase() === "CNY" ? "CNY" : "USD";
}

/** 官方价格存储币种：`official_pricing.currency` 缺省按 USD（老网关兼容） */
export function resolveOfficialSourceCurrency(
  official?: { currency?: string | null } | null,
): PriceDisplayCurrency {
  return normalizePriceCurrency(official?.currency);
}

/** 解析官方价格的展示币种：国产 CNY 模型保留原币种，USD 模型按站点/平台/模型配置展示 */
export function resolveOfficialDisplayCurrency(
  official: { currency?: string | null } | null | undefined,
  modelName: string,
  platform: string,
  currencyMeta: PricingCurrency | null,
  usdToCnyRate: number,
): PriceDisplayCurrency {
  const sourceCurrency = resolveOfficialSourceCurrency(official);
  const modelNameKey = modelName.trim().toLowerCase();
  const platformKey = platform.trim().toLowerCase();
  const modelCurrencies = currencyMeta?.officialModelCurrencies;
  const platformCurrencies = currencyMeta?.officialPlatformCurrencies;
  const hasOwn = (map: Record<string, string> | undefined, key: string) =>
    Boolean(map && Object.prototype.hasOwnProperty.call(map, key));

  const desiredCode = (
    (hasOwn(modelCurrencies, modelNameKey)
      ? modelCurrencies?.[modelNameKey]
      : undefined) ??
    (hasOwn(modelCurrencies, modelName)
      ? modelCurrencies?.[modelName]
      : undefined) ??
    (hasOwn(platformCurrencies, platformKey)
      ? platformCurrencies?.[platformKey]
      : undefined) ??
    (sourceCurrency === "CNY" ? "CNY" : undefined) ??
    currencyMeta?.officialCurrency ??
    sourceCurrency
  )
    .trim()
    .toUpperCase();

  const desired: PriceDisplayCurrency = desiredCode === "CNY" ? "CNY" : "USD";
  if (desired === sourceCurrency) return sourceCurrency;
  return Number.isFinite(usdToCnyRate) && usdToCnyRate > 0
    ? desired
    : sourceCurrency;
}

/** 按源币种与目标币种换算金额：仅当 sourceCurrency !== targetCurrency 且汇率有效时才换算 */
export function convertModelAmount(
  amount: number,
  sourceCurrency: PriceDisplayCurrency,
  targetCurrency: PriceDisplayCurrency,
  usdToCnyRate = 0,
): { amount: number; currency: PriceDisplayCurrency } {
  if (sourceCurrency === targetCurrency) {
    return { amount, currency: sourceCurrency };
  }
  if (!Number.isFinite(usdToCnyRate) || usdToCnyRate <= 0) {
    return { amount, currency: sourceCurrency };
  }
  if (sourceCurrency === "USD" && targetCurrency === "CNY") {
    return { amount: amount * usdToCnyRate, currency: "CNY" };
  }
  return { amount: amount / usdToCnyRate, currency: "USD" };
}

function formatScaledCurrency(amount: number, sym: "$" | "¥"): string {
  if (!Number.isFinite(amount)) return "—";
  const abs = Math.abs(amount);
  const maxDigits = abs > 0 && abs < 0.01 ? 6 : 4;
  if (amount === 0) return `${sym}0.00`;
  const sign = amount < 0 ? "-" : "";
  const formattedAbs = getScaledNumberFormat(maxDigits).format(abs);
  // 非 0 的极小金额避免显示成 $0.0000 / ¥0.0000
  if (Number(formattedAbs.replace(/,/g, "")) === 0 && abs > 0) {
    return `${sign}<${sym}0.000001`;
  }
  return `${sign}${sym}${formattedAbs}`;
}

export function formatModelAmount(
  amount: number,
  targetCurrency: PriceDisplayCurrency = "USD",
  usdToCnyRate = 0,
  sourceCurrency: PriceDisplayCurrency = "USD",
): string {
  if (!Number.isFinite(amount)) return "—";
  const converted = convertModelAmount(
    amount,
    sourceCurrency,
    targetCurrency,
    usdToCnyRate,
  );
  return formatScaledCurrency(
    converted.amount,
    converted.currency === "CNY" ? "¥" : "$",
  );
}

/** 站内按充值 ¥1 = $1 平台美元计价，直接按 1:1 数值格式化为人民币。 */
export function formatSiteCnyAmount(amount: number): string {
  return formatScaledCurrency(amount, "¥");
}

/**
 * 按选定展示币种（CNY / USD）与网关钱包币种配置格式化站内价格。
 * - 默认（未传 `currencyMeta` 或未声明 `walletCurrency`）对齐 live `plazaCurrency.ts` 默认 `USD` 口径；
 * - 若网关配置了 `walletCurrency`（如 CNY / USD）或 `walletUnitValue`（单钱包单位面值），先按
 *   `amount * walletUnitValue` 换算为源币种金额，再按 `usdToCnyRate` 换算到目标展示币种，
 *   避免把原生 USD 网关的价格误除以汇率或与折扣徽标口径不一致。
 */
export function formatSiteAmount(
  amount: number,
  displayCurrency: PriceDisplayCurrency = "USD",
  usdToCnyRate = 0,
  currencyMeta?: PricingCurrency | null,
): string {
  if (!Number.isFinite(amount)) return "—";
  const walletUnit =
    currencyMeta?.walletUnitValue && currencyMeta.walletUnitValue > 0
      ? currencyMeta.walletUnitValue
      : 1;
  const sourceCurrency: PriceDisplayCurrency = currencyMeta?.walletCurrency
    ? normalizePriceCurrency(currencyMeta.walletCurrency)
    : "USD";
  const scaled = amount * walletUnit;
  return formatModelAmount(
    scaled,
    displayCurrency,
    usdToCnyRate,
    sourceCurrency,
  );
}

export function officialDiscountLabel(
  ourInputPerMillion: number | null,
  officialInputPrice: number | null,
  currency: PricingCurrency | null,
  usdToCnyRate: number,
  officialCurrencyCode?: string | null,
): number | null {
  if (
    ourInputPerMillion === null ||
    officialInputPrice === null ||
    officialInputPrice <= 0
  ) {
    return null;
  }
  const sourceCode = (officialCurrencyCode || "USD").trim().toUpperCase();
  if (sourceCode !== "USD" && sourceCode !== "CNY") {
    return null;
  }
  const officialPerMillion = officialInputPrice * 1e6;
  const walletUnit =
    currency?.walletUnitValue && currency.walletUnitValue > 0
      ? currency.walletUnitValue
      : 1;
  const walletCode = (currency?.walletCurrency || "USD").trim().toUpperCase();
  if (walletCode !== "USD" && walletCode !== "CNY") {
    return null;
  }
  const walletCreditValue = ourInputPerMillion * walletUnit;

  let ratio: number | null = null;
  if (walletCode === sourceCode) {
    ratio = walletCreditValue / officialPerMillion;
  } else if (Number.isFinite(usdToCnyRate) && usdToCnyRate > 0) {
    const officialUsd =
      sourceCode === "CNY"
        ? officialPerMillion / usdToCnyRate
        : officialPerMillion;
    const walletUsd =
      walletCode === "CNY"
        ? walletCreditValue / usdToCnyRate
        : walletCreditValue;
    if (Number.isFinite(officialUsd) && officialUsd > 0) {
      ratio = walletUsd / officialUsd;
    }
  }
  if (ratio === null || !Number.isFinite(ratio)) {
    return null;
  }
  const discount = ratio * 10;
  if (!Number.isFinite(discount) || discount <= 0 || discount >= 9.95) {
    return null;
  }
  const rounded = Math.round(discount * 10) / 10;
  return rounded >= 0.1 ? rounded : null;
}

function isEffectiveRateOptions(
  value: RelayGroupRates | EffectiveRateOptions | undefined,
): value is EffectiveRateOptions {
  if (!value) return false;
  return (
    "groupRates" in value ||
    "serverTimezone" in value ||
    "serverUtcOffset" in value ||
    "now" in value
  );
}

/** 判断分组下的某个模型按当前实际生效倍率的最低单价（含个人覆盖、高峰与分时段倍率，用于「按模型」找最划算分组） */
export function primaryComparisonCost(
  group: PricingGroup,
  model: PricingModel,
  groupRatesOrOptions?: RelayGroupRates | EffectiveRateOptions,
): number {
  const pricing = model.pricing;
  if (!pricing) return Number.POSITIVE_INFINITY;
  const options: EffectiveRateOptions | undefined = isEffectiveRateOptions(
    groupRatesOrOptions,
  )
    ? groupRatesOrOptions
    : groupRatesOrOptions
      ? { groupRates: groupRatesOrOptions }
      : undefined;
  const rates = resolveEffectiveRates(group, model, options);
  const rate = rates.liveTokenRate;
  const imgRate = rates.imageRate;
  const vidRate = rates.videoRate;
  const effectiveRate = billingRateFor(
    {
      standardRate: rate,
      imageRate: imgRate,
      videoRate: vidRate,
    },
    pricing.billingMode,
  );
  const mediaTiers = resolveMediaTiers(pricing, effectiveRate);
  if (mediaTiers.length > 0) {
    return Math.min(...mediaTiers.map((tier) => tier.price));
  }
  if (
    pricing.billingMode === "per_request" &&
    pricing.perRequestPrice !== null
  ) {
    return pricing.perRequestPrice * rate;
  }
  if (pricing.billingMode === "image") {
    if (pricing.perRequestPrice !== null) {
      return pricing.perRequestPrice * imgRate;
    }
    const tok =
      pricing.inputPrice ?? pricing.outputPrice ?? pricing.imageOutputPrice;
    return tok !== null ? tok * 1e6 * imgRate : Number.POSITIVE_INFINITY;
  }
  if (pricing.billingMode === "video") {
    if (pricing.perRequestPrice !== null) {
      return pricing.perRequestPrice * vidRate;
    }
    if (pricing.outputPrice !== null) {
      return pricing.outputPrice * 1e6 * vidRate;
    }
    if (pricing.inputPrice !== null) {
      return pricing.inputPrice * 1e6 * vidRate;
    }
    return Number.POSITIVE_INFINITY;
  }
  if (pricing.inputPrice !== null) return pricing.inputPrice * 1e6 * rate;
  if (pricing.outputPrice !== null) return pricing.outputPrice * 1e6 * rate;
  return Number.POSITIVE_INFINITY;
}
