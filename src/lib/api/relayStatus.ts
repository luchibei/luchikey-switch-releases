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

export type UnifiedChannelHealth = "ok" | "degraded" | "down" | "unknown";

export function normalizeV3Health(raw: string): UnifiedChannelHealth {
  switch (raw.trim().toLowerCase()) {
    case "operational":
      return "ok";
    case "degraded":
      return "degraded";
    case "down":
      return "down";
    default:
      return "unknown";
  }
}

export function normalizeV1Health(raw: string): UnifiedChannelHealth {
  switch (raw.trim().toLowerCase()) {
    case "operational":
      return "ok";
    case "degraded":
      return "degraded";
    case "failed":
    case "error":
      return "down";
    default:
      return "unknown";
  }
}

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

// ── V3 ────────────────────────────────────────────────────────────────────────

const V3CellSchema = z
  .object({
    start: str(),
    status: str("insufficient"),
    success_rate: num(),
    ttft_p50_ms: optionalNum(),
    top_error: optionalStr(),
    probed: bool(),
    probe_latency_ms: optionalNum(),
    requests: optionalNum(),
    errors: optionalNum(),
  })
  .transform((c) => ({
    start: c.start,
    rawStatus: c.status,
    health:
      c.status === "insufficient"
        ? ("unknown" as const)
        : normalizeV3Health(c.status),
    insufficient: c.status === "insufficient",
    successRate: c.success_rate,
    ttftP50Ms: c.ttft_p50_ms,
    topError: c.top_error,
    probed: c.probed,
    probeLatencyMs: c.probe_latency_ms,
    requests: c.requests,
    errors: c.errors,
  }));

const V3ComponentSchema = z
  .object({
    id: num(),
    name: str(),
    description: optionalStr(),
    model: optionalStr(),
    multiplier: optionalNum(),
    status: str("unknown"),
    availability: optionalNum(),
    last_data_at: optionalStr(),
    cells: list(V3CellSchema.nullable()),
    group_id: optionalNum(),
  })
  .transform((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    model: c.model,
    multiplier: c.multiplier,
    health: normalizeV3Health(c.status),
    availability: c.availability,
    lastDataAt: c.last_data_at,
    cells: c.cells,
    groupId: c.group_id,
  }));

const V3StatusSchema = z
  .object({
    generated_at: str(),
    interval_minutes: num(5),
    cells: num(90),
    availability_range: str("7d"),
    availability_since: optionalStr(),
    down_error_rate: num(0.2),
    degraded_error_rate: num(0.05),
    degraded_ttft_ms: num(10000),
    min_requests: num(1),
    data_through: optionalStr(),
    footer_note: str(),
    window: z.object({
      start: str(),
      end: str(),
      latest: bool(true),
      has_older: bool(),
    }),
    featured: V3ComponentSchema.nullish().transform((v) => v ?? null),
    open_incidents: num(),
    idle_probe: bool(),
    categories: list(
      z.object({
        id: num(),
        name: str(),
        description: optionalStr(),
        availability: optionalNum(),
        components: list(V3ComponentSchema),
      }),
    ),
  })
  .transform((s) => ({
    generatedAt: s.generated_at,
    intervalMinutes: s.interval_minutes,
    cellCount: s.cells,
    availabilityRange: s.availability_range,
    availabilitySince: s.availability_since,
    dataThrough: s.data_through,
    footerNote: s.footer_note,
    window: {
      start: s.window.start,
      end: s.window.end,
      latest: s.window.latest,
      hasOlder: s.window.has_older,
    },
    featured: s.featured,
    openIncidents: s.open_incidents,
    idleProbe: s.idle_probe,
    categories: s.categories,
  }));

const V3IncidentsSchema = z
  .object({
    total: num(),
    page: num(1),
    page_size: num(20),
    since: optionalStr(),
    items: list(
      z
        .object({
          component_id: num(),
          component_name: str(),
          started_at: str(),
          ended_at: optionalStr(),
          down_slots: num(),
          top_error: optionalStr(),
        })
        .transform((i) => ({
          componentId: i.component_id,
          componentName: i.component_name,
          startedAt: i.started_at,
          endedAt: i.ended_at,
          downSlots: i.down_slots,
          topError: i.top_error,
        })),
    ),
  })
  .transform((d) => ({
    total: d.total,
    page: d.page,
    pageSize: d.page_size,
    since: d.since,
    items: d.items,
  }));

// ── V1 ────────────────────────────────────────────────────────────────────────

const V1TimelineSlotSchema = z
  .object({
    status: str(),
    raw_status: optionalStr(),
    health_reason: optionalStr(),
    latency_ms: optionalNum(),
    ping_latency_ms: optionalNum(),
    checked_at: str(),
  })
  .transform((t) => ({
    health: normalizeV1Health(t.status),
    rawStatus: t.raw_status,
    healthReason: t.health_reason,
    latencyMs: t.latency_ms,
    pingLatencyMs: t.ping_latency_ms,
    checkedAt: t.checked_at,
  }));

const V1ItemSchema = z
  .object({
    id: num(),
    name: str(),
    provider: str(),
    group_name: str(),
    primary_model: str(),
    primary_status: str(),
    primary_latency_ms: optionalNum(),
    primary_ping_latency_ms: optionalNum(),
    availability_7d: num(),
    health_reason: optionalStr(),
    extra_models: list(
      z
        .object({
          model: str(),
          status: str(),
          latency_ms: optionalNum(),
        })
        .transform((m) => ({
          model: m.model,
          health: normalizeV1Health(m.status),
          latencyMs: m.latency_ms,
        })),
    ),
    timeline: list(V1TimelineSlotSchema),
    today_cache_rate: z
      .object({
        has_samples: bool(),
        cache_rate: num(),
      })
      .nullish()
      .transform((v) =>
        v ? { hasSamples: v.has_samples, cacheRate: v.cache_rate } : null,
      ),
    degradation_check_enabled: bool(),
    degradation_last_checked_at: optionalStr(),
  })
  .transform((m) => ({
    id: m.id,
    name: m.name,
    provider: m.provider,
    groupName: m.group_name,
    primaryModel: m.primary_model,
    health: normalizeV1Health(m.primary_status),
    primaryLatencyMs: m.primary_latency_ms,
    primaryPingLatencyMs: m.primary_ping_latency_ms,
    availability7d: m.availability_7d,
    healthReason: m.health_reason,
    extraModels: m.extra_models,
    timeline: m.timeline,
    todayCacheRate: m.today_cache_rate,
    degradationCheckEnabled: m.degradation_check_enabled,
    degradationLastCheckedAt: m.degradation_last_checked_at,
  }));

const V1ListSchema = z.object({ items: list(V1ItemSchema) });

const V1DetailSchema = z
  .object({
    id: num(),
    name: str(),
    provider: str(),
    group_name: str(),
    models: list(
      z
        .object({
          model: str(),
          latest_status: str(),
          latest_latency_ms: optionalNum(),
          availability_7d: num(),
          availability_15d: num(),
          availability_30d: num(),
          avg_latency_7d_ms: optionalNum(),
        })
        .transform((m) => ({
          model: m.model,
          health: normalizeV1Health(m.latest_status),
          latestLatencyMs: m.latest_latency_ms,
          availability7d: m.availability_7d,
          availability15d: m.availability_15d,
          availability30d: m.availability_30d,
          avgLatency7dMs: m.avg_latency_7d_ms,
        })),
    ),
  })
  .transform((d) => ({
    id: d.id,
    name: d.name,
    provider: d.provider,
    groupName: d.group_name,
    models: d.models,
  }));

// ── V2（当前线上默认开启的模式）──────────────────────────────────────────────

const V2MetricSchema = z
  .object({
    has_samples: bool(),
    error_rate: num(),
    success_rate: num(),
    cache_rate: num(),
    ttft: z
      .object({
        p50_ms: optionalNum(),
        p90_ms: optionalNum(),
        avg_ms: optionalNum(),
      })
      .nullish()
      .transform((v) =>
        v ? { p50Ms: v.p50_ms, p90Ms: v.p90_ms, avgMs: v.avg_ms } : null,
      ),
  })
  .transform((m) => ({
    hasSamples: m.has_samples,
    errorRate: m.error_rate,
    successRate: m.success_rate,
    cacheRate: m.cache_rate,
    ttft: m.ttft,
  }));

const V2HealthSchema = z
  .object({
    overall: str("unknown"),
    error_rate: str("unknown"),
    ttft: str("unknown"),
    score: optionalNum(),
    minimum_sample: num(),
  })
  .transform((h) => ({
    health: normalizeV2Health(h.overall),
    errorRateHealth: normalizeV2Health(h.error_rate),
    ttftHealth: normalizeV2Health(h.ttft),
    score: h.score,
    minimumSample: h.minimum_sample,
  }));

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

/** 数据覆盖范围（矩阵、汇总、按模型、错误分布共用） */
const V2CoverageSchema = z
  .object({
    requested_start: str(),
    requested_end: optionalStr(),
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
    dataThrough: c.data_through,
    coverageComplete: c.coverage_complete,
    bucketSeconds: c.bucket_seconds,
    bootstrap: c.bootstrap,
  }));

const V2MatrixSchema = z
  .object({
    group_by: str("platform_group"),
    coverage: V2CoverageSchema,
    items: list(
      z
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
          candy_checks: list(
            z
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
                    })
                    .transform((r) => ({
                      checkedAt: r.checked_at,
                      verdict: r.verdict,
                      latencyMs: r.latency_ms,
                    })),
                ),
              })
              .transform((c) => ({
                model: c.model,
                reasoningEffort: c.reasoning_effort,
                intervalMinutes: c.interval_minutes,
                historyLimit: c.history_limit,
                results: c.results,
              })),
          ),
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
          candyChecks: i.candy_checks,
        })),
    ),
  })
  .transform((d) => ({
    groupBy: d.group_by,
    coverage: d.coverage,
    items: d.items,
  }));

/** 整体汇总（只取指标与健康度；趋势和配置不在应用里用，丢掉） */
const V2SnapshotSchema = z
  .object({
    coverage: V2CoverageSchema,
    metrics: V2MetricSchema,
    health: V2HealthSchema,
  })
  .transform((d) => ({
    coverage: d.coverage,
    metrics: d.metrics,
    health: d.health,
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

// ── 鹈鹕测智作品展示（只取元数据摘要，永不在应用内加载 HTML）──────────────────
// 网关 GET /pelican-showcase 回 { enabled, max_items, retention_days, groups:[{ id, name,
// platform, items:[{ id, group_id, model_id, reasoning_effort, latency_ms, generated_at }] }] }；
// 分组按站点顺序，作品按生成时间从新到旧。展示关闭时 enabled=false、groups=[]。

const PelicanItemSchema = z
  .object({
    id: num(),
    group_id: num(),
    model_id: str(),
    reasoning_effort: optionalStr(),
    latency_ms: optionalNum(),
    generated_at: str(),
  })
  .transform((p) => ({
    id: p.id,
    groupId: p.group_id,
    model: p.model_id,
    reasoningEffort: p.reasoning_effort,
    latencyMs: p.latency_ms,
    generatedAt: p.generated_at,
  }));

const PelicanGroupSchema = z
  .object({
    id: num(),
    name: str(),
    platform: str(),
    items: list(PelicanItemSchema),
  })
  .transform((g) => ({
    id: g.id,
    name: g.name,
    platform: g.platform,
    items: g.items,
  }));

const PelicanShowcaseSchema = z
  .object({
    enabled: bool(),
    max_items: num(),
    retention_days: num(),
    groups: list(PelicanGroupSchema),
  })
  .transform((d) => ({
    enabled: d.enabled,
    maxItems: d.max_items,
    retentionDays: d.retention_days,
    groups: d.groups,
  }));

export type V3StatusData = z.output<typeof V3StatusSchema>;
export type V3IncidentsData = z.output<typeof V3IncidentsSchema>;
export type V1ListData = z.output<typeof V1ListSchema>;
export type V1DetailData = z.output<typeof V1DetailSchema>;
export type V2MatrixData = z.output<typeof V2MatrixSchema>;
export type V2SnapshotData = z.output<typeof V2SnapshotSchema>;
export type V2ModelsData = z.output<typeof V2ModelsSchema>;
export type V2ErrorsData = z.output<typeof V2ErrorsSchema>;
export type PelicanShowcase = z.output<typeof PelicanShowcaseSchema>;
export type PelicanShowcaseGroup = PelicanShowcase["groups"][number];

/** 渠道状态 V2 的时间范围（和网页控制台一样） */
export const V2_MONITOR_RANGES = ["90m", "24h", "7d", "30d"] as const;
export type V2MonitorRange = (typeof V2_MONITOR_RANGES)[number];

export const statusApi = {
  v2Matrix: (query: Record<string, string>): Promise<V2MatrixData> =>
    relayCall("monitor.v2Matrix", V2MatrixSchema, { query }),
  v2Snapshot: (range: V2MonitorRange): Promise<V2SnapshotData> =>
    relayCall("monitor.v2Snapshot", V2SnapshotSchema, { query: { range } }),
  v2Models: (range: V2MonitorRange): Promise<V2ModelsData> =>
    relayCall("monitor.v2Models", V2ModelsSchema, { query: { range } }),
  v2Errors: (range: V2MonitorRange): Promise<V2ErrorsData> =>
    relayCall("monitor.v2Errors", V2ErrorsSchema, { query: { range } }),
  v3Status: (end?: string): Promise<V3StatusData> =>
    relayCall(
      "monitor.v3Status",
      V3StatusSchema,
      end ? { query: { end } } : undefined,
    ),
  v3Incidents: (page = 1, pageSize = 20): Promise<V3IncidentsData> =>
    relayCall("monitor.v3Incidents", V3IncidentsSchema, {
      query: { page: String(page), page_size: String(pageSize) },
    }),
  v1List: (): Promise<V1ListData> => relayCall("monitor.v1List", V1ListSchema),
  v1Detail: (id: number): Promise<V1DetailData> =>
    relayCall("monitor.v1Detail", V1DetailSchema, { path: { id: String(id) } }),
  pelicanList: (): Promise<PelicanShowcase> =>
    relayCall("pelican.list", PelicanShowcaseSchema),
};
