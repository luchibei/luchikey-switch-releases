import { z } from "zod";
import {
  bool,
  list,
  num,
  optionalNum,
  optionalStr,
  relayCall,
  str,
  type RelayEndpoint,
} from "./relayGateway";
import { statusV2Api } from "./relayStatusV2";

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
    case "succeeded":
    case "success":
    case "ok":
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

// V2 的 schema、类型和接口在 relayStatusV2.ts（这里转出，调用方不用改）
export {
  EMPTY_V2_FILTERS,
  V2_MONITOR_RANGES,
  normalizeV2Health,
  v2FilterQuery,
  type V2Bucket,
  type V2Coverage,
  type V2DimensionsData,
  type V2ErrorsData,
  type V2Filters,
  type V2Health,
  type V2MatrixData,
  type V2Metric,
  type V2ModelsData,
  type V2MonitorRange,
  type V2SnapshotData,
  type V2UsersData,
} from "./relayStatusV2";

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
    models: z.array(z.string()).nullish(),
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
    // 网页 monitorV3.ts:14-16：有 models 用 models，否则退回单个 model
    models: c.models ? c.models.filter(Boolean) : c.model ? [c.model] : [],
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
    downErrorRate: s.down_error_rate,
    degradedErrorRate: s.degraded_error_rate,
    degradedTtftMs: s.degraded_ttft_ms,
    minRequests: s.min_requests,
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
    status: t.status.trim().toLowerCase(),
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
    degradation_check_models: list(str()),
    latest_quota: z.unknown().optional(),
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
    ...(m.degradation_check_models.length > 0
      ? { degradationCheckModels: m.degradation_check_models }
      : {}),
    ...(m.latest_quota !== undefined && m.latest_quota !== null
      ? { latestQuota: m.latest_quota }
      : {}),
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

const V1DegradationQuestionSchema = z
  .object({
    id: optionalNum(),
    title: optionalStr(),
    name: optionalStr(),
    prompt: optionalStr(),
  })
  .nullish()
  .catch(null);

export const V1DegradationCheckItemSchema = z
  .object({
    id: optionalNum(),
    model: optionalStr(),
    status: str("unknown"),
    reason: optionalStr(),
    trigger_reason: optionalStr(),
    health_reason: optionalStr(),
    error_message: optionalStr(),
    latency_ms: optionalNum(),
    ttft_ms: optionalNum(),
    checked_at: optionalStr(),
    created_at: optionalStr(),
    message: optionalStr(),
    summary: optionalStr(),
    detail: optionalStr(),
    response_text: optionalStr(),
    response_bytes: optionalNum(),
    output_truncated: bool(),
    is_degraded: bool(),
    question: V1DegradationQuestionSchema,
  })
  .transform((c) => {
    const errorMessage = c.error_message?.trim() || null;
    const message =
      errorMessage ??
      c.message?.trim() ??
      c.summary?.trim() ??
      c.detail?.trim() ??
      null;
    const questionTitle =
      c.question?.title?.trim() || c.question?.name?.trim() || null;
    const questionPrompt = c.question?.prompt?.trim() || null;
    return {
      id: c.id,
      model: c.model,
      status: c.status.trim().toLowerCase(),
      health: normalizeV1Health(c.status),
      reason: c.reason ?? c.trigger_reason ?? c.health_reason ?? null,
      errorMessage,
      latencyMs: c.latency_ms ?? c.ttft_ms ?? null,
      checkedAt: c.checked_at ?? c.created_at ?? null,
      message,
      questionTitle,
      questionPrompt,
      responseText: c.response_text ?? null,
      responseBytes: c.response_bytes ?? null,
      outputTruncated: c.output_truncated,
      isDegraded: c.is_degraded,
    };
  });

const V1DegradationChecksSchema = z
  .union([
    z
      .object({
        items: list(V1DegradationCheckItemSchema),
        checks: list(V1DegradationCheckItemSchema),
        total: optionalNum(),
      })
      .transform((d) => {
        const items = d.items.length > 0 ? d.items : d.checks;
        return { items, total: d.total ?? items.length };
      }),
    list(V1DegradationCheckItemSchema).transform((items) => ({
      items,
      total: items.length,
    })),
  ])
  .transform((d) => d);

export type V3StatusData = z.output<typeof V3StatusSchema>;
export type V3IncidentsData = z.output<typeof V3IncidentsSchema>;
export type V1ListData = z.output<typeof V1ListSchema>;
export type V1DetailData = z.output<typeof V1DetailSchema>;
export type V1DegradationChecksData = z.output<
  typeof V1DegradationChecksSchema
>;

export const statusApi = {
  ...statusV2Api,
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
  v1DegradationChecks: (
    id: number,
    options?: { summary?: "0" | "1"; limit?: number; ids?: string },
  ): Promise<V1DegradationChecksData> =>
    relayCall(
      "monitor.v1DegradationChecks" as RelayEndpoint,
      V1DegradationChecksSchema,
      {
        path: { id: String(id) },
        query: {
          summary: options?.summary ?? "1",
          ...(options?.limit ? { limit: String(options.limit) } : {}),
          ...(options?.ids ? { ids: options.ids } : {}),
        },
      },
    ),
};
