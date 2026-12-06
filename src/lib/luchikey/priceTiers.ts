import type {
  ModelPricingDetails,
  PricingBillingMode,
  PricingGroup,
  PricingInterval,
  PricingModel,
} from "@/lib/api/relayPricing";
import { isValidPeakWindow, type EffectiveRates } from "./modelPrice";

export type BillingSection =
  | "token"
  | "per_request"
  | "image"
  | "video"
  | "other";

const EFFORT_ORDER = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

const EFFORT_RANK = new Map<string, number>(
  EFFORT_ORDER.map((key, index) => [key, index]),
);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatTokenCount(n: number): string {
  if (n >= 1e6) return `${round2(n / 1e6)}M`;
  if (n >= 1e3) return `${round2(n / 1e3)}K`;
  return String(n);
}

/** 按计费模式选取生效倍率：图片用 imageRate，视频用 videoRate，其余用 standardRate */
export function billingRateFor(
  rates: Pick<EffectiveRates, "standardRate" | "imageRate" | "videoRate">,
  mode: PricingBillingMode,
): number {
  if (mode === "image") return rates.imageRate;
  if (mode === "video") return rates.videoRate;
  return rates.standardRate;
}

/** 档位标签：有 tierLabel 原样用，否则按 maxTokens 写成 ≤上限 或 >下限 */
export function formatTierLabel(
  iv: Pick<PricingInterval, "tierLabel" | "minTokens" | "maxTokens">,
): string {
  const custom = iv.tierLabel.trim();
  if (custom) return custom;
  if (iv.maxTokens === null) return `>${formatTokenCount(iv.minTokens)}`;
  return `≤${formatTokenCount(iv.maxTokens)}`;
}

/** 解析图片 / 视频 / 按次模型的档位单价（保留接口顺序） */
export function resolveMediaTiers(
  pricing: ModelPricingDetails | null,
  rate: number,
): { label: string; price: number }[] {
  if (
    !pricing ||
    (pricing.billingMode !== "image" &&
      pricing.billingMode !== "video" &&
      pricing.billingMode !== "per_request")
  ) {
    return [];
  }
  const result: { label: string; price: number }[] = [];
  for (const iv of pricing.intervals) {
    if (iv.perRequestPrice === null) continue;
    result.push({
      label: formatTierLabel(iv),
      price: iv.perRequestPrice * rate,
    });
  }
  return result;
}

/** embed / rerank 模型且只有输入价、无输出价时为「仅输入计费」 */
export function isInputOnlyModel(model: PricingModel): boolean {
  const p = model.pricing;
  if (!p) return false;
  const lower = model.name.toLowerCase();
  return (
    (lower.includes("embed") || lower.includes("rerank")) &&
    p.inputPrice !== null &&
    (p.outputPrice === null || p.outputPrice === 0)
  );
}

/** 模型是否有任意有效报价（用于分组内把有价格的模型排在前面） */
export function modelHasPrice(model: PricingModel): boolean {
  const p = model.pricing;
  if (!p) return false;
  if (p.billingMode === "image") {
    return (
      resolveMediaTiers(p, 1).length > 0 ||
      p.perRequestPrice !== null ||
      p.inputPrice !== null ||
      p.outputPrice !== null ||
      p.imageInputPrice !== null ||
      p.imageOutputPrice !== null
    );
  }
  if (p.billingMode === "video") {
    return (
      resolveMediaTiers(p, 1).length > 0 ||
      p.perRequestPrice !== null ||
      p.outputPrice !== null ||
      p.inputPrice !== null
    );
  }
  if (p.billingMode === "per_request") {
    return resolveMediaTiers(p, 1).length > 0 || p.perRequestPrice !== null;
  }
  if (p.billingMode === "token") {
    return (
      p.inputPrice !== null ||
      p.outputPrice !== null ||
      p.cacheWritePrice !== null ||
      p.cacheWrite1hPrice !== null ||
      p.cacheWrite12hPrice !== null ||
      p.cacheReadPrice !== null ||
      p.imageInputPrice !== null ||
      p.imageOutputPrice !== null
    );
  }
  return false;
}

/** 计费分节归类（pricing 为 null 归入 token） */
export function billingSectionOf(model: PricingModel): BillingSection {
  const mode = model.pricing?.billingMode;
  if (!mode || mode === "token") return "token";
  if (mode === "per_request" || mode === "image" || mode === "video") {
    return mode;
  }
  return "other";
}

/** 分时段倍率 = round(基础倍率 * 时段倍率 * 1000) / 1000 */
export function periodRate(baseRate: number, periodMultiplier: number): number {
  return Math.round(baseRate * periodMultiplier * 1000) / 1000;
}

/** 格式化 HH:mm:ss–HH:mm:ss 时段，仅去掉末尾秒级 :00，保留 HH:mm 的整点 :00 */
export function formatTimeWindow(startTime: string, endTime: string): string {
  const trim = (s: string) => s.trim().replace(/^(\d{1,2}:\d{2}):00$/, "$1");
  return `${trim(startTime)}–${trim(endTime)}`;
}

/** 思考档位倍率按标准顺序排列，未认识的档位按字母序跟在后面；过滤 <=0 或非有限数 */
export function orderedEffortEntries(
  multipliers: Record<string, number>,
): [string, number][] {
  return Object.entries(multipliers)
    .filter(([, val]) => Number.isFinite(val) && val > 0)
    .sort(([a], [b]) => {
      const ra = EFFORT_RANK.get(a.toLowerCase());
      const rb = EFFORT_RANK.get(b.toLowerCase());
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return a.localeCompare(b);
    });
}

/** 订阅分组有效高峰时段窗口（无效时返回 null） */
export function groupPeakWindow(
  group: Pick<
    PricingGroup,
    "subscriptionType" | "peakRateEnabled" | "peakStart" | "peakEnd"
  >,
): string | null {
  if (
    group.subscriptionType !== "standard" &&
    group.peakRateEnabled &&
    isValidPeakWindow(group.peakStart, group.peakEnd)
  ) {
    return `${group.peakStart}–${group.peakEnd}`;
  }
  return null;
}
