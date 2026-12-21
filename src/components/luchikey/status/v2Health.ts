import type {
  UnifiedChannelHealth,
  V2Health,
  V2Metric,
} from "@/lib/api/relayStatus";

/**
 * V2 健康分着色（照网页 monitorFormat.healthScoreClass）：0–100 分，≥80 正常、50–79 性能下降、
 * <50 服务异常；网页用 11 档渐变，应用只用 4 种语义色。普通用户的 request_count 被清零，
 * 所以「有没有流量」改看 has_samples。
 */

export type V2HealthMode = "overall" | "errorRate" | "ttft" | "cache";

export const V2_HEALTH_MODES: readonly V2HealthMode[] = [
  "overall",
  "errorRate",
  "ttft",
  "cache",
];

const OK_FROM = 80;
const DEGRADED_FROM = 50;

/**
 * 与网页及 KPI 卡片一致的有效可用率：`1 - errorRate`（排除已忽略的客户端取消等误差，
 * 避免与顶栏 `V2SnapshotTiles` 口径冲突）。
 */
export function effectiveAvailability(errorRate: number): number {
  const safe = Number.isFinite(errorRate) ? errorRate : 0;
  return Math.max(0, Math.min(1, 1 - safe));
}

/** 0–10 十一档健康分等级（用于高分辨率时间轴提示与配色扩展） */
export function scoreGradientLevel(
  score: number | null | undefined,
  hasSamples: boolean,
): number | null {
  if (
    !hasSamples ||
    score === null ||
    score === undefined ||
    !Number.isFinite(score)
  ) {
    return null;
  }
  return Math.max(0, Math.min(10, Math.round(score / 10)));
}

/** 所选模式的分数（旧网关没有分数时 null） */
export function modeScore(health: V2Health, mode: V2HealthMode): number | null {
  switch (mode) {
    case "errorRate":
      return health.errorRateScore;
    case "ttft":
      return health.ttftScore;
    case "cache":
      return health.cacheScore;
    default:
      return health.score;
  }
}

/** 所选模式的粗粒度状态（分数缺失时回落用） */
export function modeCoarse(
  health: V2Health,
  mode: V2HealthMode,
): UnifiedChannelHealth {
  switch (mode) {
    case "errorRate":
      return health.errorRateHealth;
    case "ttft":
      return health.ttftHealth;
    case "cache":
      return health.cacheHealth;
    default:
      return health.health;
  }
}

/**
 * 分数换成状态：没有样本 unknown；有分数按阈值；没分数时首字模式 unknown
 * （只有非流式请求时没有首字样本，不能画成异常），其余回落到粗粒度状态。
 */
export function scoreState(
  score: number | null | undefined,
  coarse: UnifiedChannelHealth,
  hasSamples: boolean,
  mode: V2HealthMode,
): UnifiedChannelHealth {
  if (!hasSamples) return "unknown";
  if (score === null || score === undefined || !Number.isFinite(score)) {
    return mode === "ttft" ? "unknown" : coarse;
  }
  if (score >= OK_FROM) return "ok";
  if (score >= DEGRADED_FROM) return "degraded";
  return "down";
}

/** 一行（或一个时间桶）在所选模式下的状态 */
export function healthStateFor(
  health: V2Health,
  metrics: V2Metric,
  mode: V2HealthMode,
): UnifiedChannelHealth {
  return scoreState(
    modeScore(health, mode),
    modeCoarse(health, mode),
    metrics.hasSamples,
    mode,
  );
}
