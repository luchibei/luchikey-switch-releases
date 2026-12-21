import { z } from "zod";
import {
  bool,
  list,
  num,
  optionalNum,
  optionalStr,
  relayCall,
  str,
} from "./relayGateway";
import type { UnifiedChannelHealth } from "./relayStatus";

/**
 * 渠道状态 V2（网关 /channel-monitor-v2/*）的数据层：矩阵、整体汇总（含趋势和刷新间隔）、
 * 按模型、错误分布、用户排行、筛选项目录。普通用户拿到的请求量、token 数都被网关清零，
 * 所以这里只解析比率、延迟、吞吐（站点允许时）和健康度。
 */

export function normalizeV2Health(raw: string): UnifiedChannelHealth {
  switch (raw.trim().toLowerCase()) {
    case "healthy":
      return "ok";
    case "warning":
      return "degraded";
    case "critical":
      return "down";
    default:
      return "unknown";
  }
}

const V2LatencySchema = z
  .object({
    p50_ms: optionalNum(),
    p90_ms: optionalNum(),
    p95_ms: optionalNum(),
    avg_ms: optionalNum(),
  })
  .nullish()
  .transform((v) =>
    v
      ? {
          p50Ms: v.p50_ms,
          p90Ms: v.p90_ms,
          p95Ms: v.p95_ms,
          avgMs: v.avg_ms,
        }
      : null,
  );

const V2MetricSchema = z
  .object({
    has_samples: bool(),
    error_rate: num(),
    success_rate: num(),
    cache_rate: num(),
    rpm: num(),
    tpm: num(),
    ttft: V2LatencySchema,
    duration: V2LatencySchema,
  })
  .transform((m) => ({
    hasSamples: m.has_samples,
    errorRate: m.error_rate,
    successRate: m.success_rate,
    cacheRate: m.cache_rate,
    /** 每分钟请求数（站点隐藏吞吐时网关给 0，显示与否只看设置） */
    rpm: m.rpm,
    /** 每分钟 token 数 */
    tpm: m.tpm,
    ttft: m.ttft,
    duration: m.duration,
  }));

const V2HealthSchema = z
  .object({
    overall: str("unknown"),
    error_rate: str("unknown"),
    ttft: str("unknown"),
    cache: str("unknown"),
    score: optionalNum(),
    error_rate_score: optionalNum(),
    ttft_score: optionalNum(),
    cache_score: optionalNum(),
    minimum_sample: num(),
  })
  .transform((h) => ({
    health: normalizeV2Health(h.overall),
    errorRateHealth: normalizeV2Health(h.error_rate),
    ttftHealth: normalizeV2Health(h.ttft),
    cacheHealth: normalizeV2Health(h.cache),
    /** 综合健康分 0–100（旧网关可能没有） */
    score: h.score,
    errorRateScore: h.error_rate_score,
    ttftScore: h.ttft_score,
    cacheScore: h.cache_score,
    minimumSample: h.minimum_sample,
  }));

export type V2Metric = z.output<typeof V2MetricSchema>;
export type V2Health = z.output<typeof V2HealthSchema>;

const V2BucketSchema = z
  .object({
    bucket_start: str(),
    metrics: V2MetricSchema,
    health: V2HealthSchema,
  })
  .transform((b) => ({
    bucketStart: b.bucket_start,
    metrics: b.metrics,
    health: b.health,
  }));

export type V2Bucket = z.output<typeof V2BucketSchema>;

/** 数据覆盖范围（矩阵、汇总、按模型、错误分布共用） */
const V2CoverageSchema = z
  .object({
    requested_start: str(),
    requested_end: optionalStr(),
    coverage_start: optionalStr(),
    data_through: str(),
    coverage_complete: bool(),
    bucket_seconds: num(),
    bootstrap: z
      .object({
        active: bool(),
        progress_percent: num(),
      })
      .nullish()
      .transform((b) =>
        b ? { active: b.active, progressPercent: b.progress_percent } : null,
      ),
  })
  .transform((c) => ({
    requestedStart: c.requested_start,
    requestedEnd: c.requested_end,
    /** 真正有数据的起点（回填中可能晚于 requestedStart） */
    coverageStart: c.coverage_start,
    dataThrough: c.data_through,
    coverageComplete: c.coverage_complete,
    bucketSeconds: c.bucket_seconds,
    bootstrap: c.bootstrap,
  }));

export type V2Coverage = z.output<typeof V2CoverageSchema>;

const V2CandyCheckSchema = z
  .object({
    model: str(),
    reasoning_effort: str(),
    interval_minutes: num(),
    history_limit: num(),
    results: list(
      z
        .object({
          checked_at: str(),
          verdict: str(),
          latency_ms: num(),
          reason: optionalStr(),
          answer_preview: optionalStr(),
        })
        .transform((r) => ({
          checkedAt: r.checked_at,
          verdict: r.verdict,
          latencyMs: r.latency_ms,
          ...(r.reason ? { reason: r.reason } : {}),
          ...(r.answer_preview ? { answerPreview: r.answer_preview } : {}),
        })),
    ),
  })
  .transform((c) => ({
    model: c.model,
    reasoningEffort: c.reasoning_effort,
    intervalMinutes: c.interval_minutes,
    historyLimit: c.history_limit,
    results: c.results,
  }));

const V2MatrixItemSchema = z
  .object({
    platform: str(),
    group_id: optionalNum(),
    group_name: str(),
    model: optionalStr(),
    group_rate_multiplier: optionalNum(),
    metrics: V2MetricSchema,
    health: V2HealthSchema,
    buckets: list(V2BucketSchema),
    sample_buckets: z
      .array(V2BucketSchema)
      .nullish()
      .transform((v) => v ?? []),
    candy_checks: list(V2CandyCheckSchema),
    candy: V2CandyCheckSchema.nullish(),
  })
  .transform((i) => ({
    platform: i.platform,
    groupId: i.group_id,
    groupName: i.group_name,
    model: i.model,
    groupRateMultiplier: i.group_rate_multiplier,
    metrics: i.metrics,
    health: i.health,
    buckets: i.buckets,
    sampleBuckets: i.sample_buckets,
    candyChecks:
      i.candy_checks.length > 0 ? i.candy_checks : i.candy ? [i.candy] : [],
  }));

const V2MatrixSchema = z
  .object({
    group_by: str("platform_group"),
    coverage: V2CoverageSchema,
    items: list(V2MatrixItemSchema),
  })
  .transform((d) => ({
    groupBy: d.group_by,
    coverage: d.coverage,
    items: d.items,
  }));

/** 整体汇总：指标、健康度、趋势（每个时间桶一点）和刷新间隔 */
const V2SnapshotSchema = z
  .object({
    coverage: V2CoverageSchema,
    metrics: V2MetricSchema,
    health: V2HealthSchema,
    trend: list(V2BucketSchema),
    config: z
      .object({
        refresh_interval_seconds: optionalNum(),
        card_timeline_mode: optionalStr(),
        health_thresholds: z.record(z.string(), z.unknown()).nullish(),
      })
      .nullish()
      .transform((c) => ({
        refreshIntervalSeconds: c?.refresh_interval_seconds ?? null,
        ...(c?.card_timeline_mode === "windows" ||
        c?.card_timeline_mode === "samples"
          ? { cardTimelineMode: c.card_timeline_mode }
          : {}),
        ...(c?.health_thresholds
          ? { healthThresholds: c.health_thresholds }
          : {}),
      })),
  })
  .transform((d) => ({
    coverage: d.coverage,
    metrics: d.metrics,
    health: d.health,
    trend: d.trend,
    config: d.config,
  }));

/** 按模型统计（普通用户只拿到比率、延迟和健康度，请求量都被网关清零） */
const V2ModelsSchema = z
  .object({
    coverage: V2CoverageSchema,
    items: list(
      z
        .object({
          platform: str(),
          model: str(),
          metrics: V2MetricSchema,
          health: V2HealthSchema,
        })
        .transform((m) => ({
          platform: m.platform,
          model: m.model,
          metrics: m.metrics,
          health: m.health,
        })),
    ),
  })
  .transform((d) => ({ coverage: d.coverage, items: d.items }));

/** 错误类别分布（普通用户只有比例和「已忽略」标记，没有条数和明细） */
const V2ErrorsSchema = z
  .object({
    coverage: V2CoverageSchema,
    items: list(
      z.object({
        category: str("other"),
        rate: num(),
        ignored: bool(),
      }),
    ),
  })
  .transform((d) => ({ coverage: d.coverage, items: d.items }));

/**
 * 用户排行：前 10 名加本人（本人没流量时 rank=0、附在末尾）。别的用户网关已匿名成
 * 「Other user #N」，本人是「Me」（都是英文，界面自己翻）；user_id、email、username、
 * can_drilldown 一律不解析。站点隐藏排行时 items 为空。
 */
const V2UsersSchema = z
  .object({
    coverage: V2CoverageSchema,
    items: list(
      z
        .object({
          rank: num(),
          display_label: str(),
          is_self: bool(),
          metrics: V2MetricSchema,
        })
        .transform((u) => ({
          rank: u.rank,
          displayLabel: u.display_label,
          isSelf: u.is_self,
          metrics: u.metrics,
        })),
    ),
  })
  .transform((d) => ({ coverage: d.coverage, items: d.items }));

/** 筛选项目录（只看 range；request_count 对普通用户恒为 0，不解析） */
const V2DimensionsSchema = z
  .object({
    platforms: list(z.object({ value: str(), label: str() })),
    groups: list(
      z
        .object({ id: num(), name: str(), platform: optionalStr() })
        .transform((g) => ({ id: g.id, name: g.name, platform: g.platform })),
    ),
    models: list(
      z
        .object({ value: str(), label: str(), platform: optionalStr() })
        .transform((m) => ({
          value: m.value,
          label: m.label,
          platform: m.platform,
        })),
    ),
  })
  .transform((d) => ({
    platforms: d.platforms.filter((p) => p.value !== ""),
    groups: d.groups.filter((g) => g.id > 0),
    models: d.models.filter((m) => m.value !== ""),
  }));

export type V2MatrixData = z.output<typeof V2MatrixSchema>;
export type V2SnapshotData = z.output<typeof V2SnapshotSchema>;
export type V2ModelsData = z.output<typeof V2ModelsSchema>;
export type V2ErrorsData = z.output<typeof V2ErrorsSchema>;
export type V2UsersData = z.output<typeof V2UsersSchema>;
export type V2DimensionsData = z.output<typeof V2DimensionsSchema>;

/** 渠道状态 V2 的时间范围（和网页控制台一样） */
export const V2_MONITOR_RANGES = ["90m", "24h", "7d", "30d"] as const;
export type V2MonitorRange = (typeof V2_MONITOR_RANGES)[number];

/** 平台 / 分组 / 模型多选筛选（空数组 = 不限） */
export interface V2Filters {
  readonly platforms: readonly string[];
  readonly groupIds: readonly number[];
  readonly models: readonly string[];
}

export const EMPTY_V2_FILTERS: V2Filters = {
  platforms: [],
  groupIds: [],
  models: [],
};

/** 去重、排序后用英文逗号拼起来（网关按逗号拆开） */
export function joinFilterValues(values: readonly (string | number)[]): string {
  const unique = Array.from(new Set(values.map((v) => String(v).trim())));
  const kept = unique.filter((v) => v !== "");
  const numeric =
    values.length > 0 && values.every((v) => typeof v === "number");
  const sorted = numeric
    ? [...kept].sort((a, b) => Number(a) - Number(b))
    : [...kept].sort();
  return sorted.join(",");
}

/** range 加筛选的查询参数；空的维度不出现 */
export function v2FilterQuery(
  range: V2MonitorRange,
  filters: V2Filters = EMPTY_V2_FILTERS,
): Record<string, string> {
  const platform = joinFilterValues(filters.platforms);
  const groupId = joinFilterValues(filters.groupIds);
  const model = joinFilterValues(filters.models);
  return {
    range,
    ...(platform ? { platform } : {}),
    ...(groupId ? { group_id: groupId } : {}),
    ...(model ? { model } : {}),
  };
}

export const statusV2Api = {
  v2Matrix: (query: Record<string, string>): Promise<V2MatrixData> =>
    relayCall("monitor.v2Matrix", V2MatrixSchema, { query }),
  v2Snapshot: (
    range: V2MonitorRange,
    filters?: V2Filters,
  ): Promise<V2SnapshotData> =>
    relayCall("monitor.v2Snapshot", V2SnapshotSchema, {
      query: v2FilterQuery(range, filters),
    }),
  v2Models: (
    range: V2MonitorRange,
    filters?: V2Filters,
  ): Promise<V2ModelsData> =>
    relayCall("monitor.v2Models", V2ModelsSchema, {
      query: v2FilterQuery(range, filters),
    }),
  v2Errors: (
    range: V2MonitorRange,
    filters?: V2Filters,
  ): Promise<V2ErrorsData> =>
    relayCall("monitor.v2Errors", V2ErrorsSchema, {
      query: v2FilterQuery(range, filters),
    }),
  v2Users: (range: V2MonitorRange, filters?: V2Filters): Promise<V2UsersData> =>
    relayCall("monitor.v2Users", V2UsersSchema, {
      query: v2FilterQuery(range, filters),
    }),
  v2Dimensions: (range: V2MonitorRange): Promise<V2DimensionsData> =>
    relayCall("monitor.v2Dimensions", V2DimensionsSchema, {
      query: { range },
    }),
};
