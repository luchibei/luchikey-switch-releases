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

const NamedSchema = z
  .object({ id: num(), name: str() })
  .nullish()
  .transform((value) => value ?? null);

const CustomerCostCacheDetailSchema = z.object({
  kind: str(),
  tokens: optionalNum(),
  unit_price: optionalNum(),
});

const CustomerCostProbePenaltySchema = z.object({
  minimum_charge: optionalNum(),
  adjustment: optionalNum(),
  actual_cost: optionalNum(),
  original_output_tokens: optionalNum(),
  billing_output_tokens: optionalNum(),
  output_token_price: optionalNum(),
});

const CustomerCostDetailsSchema = z
  .object({
    version: optionalNum(),
    free_fast: bool(),
    free_ultrafast: bool(),
    input_cost: optionalNum(),
    output_cost: optionalNum(),
    image_input_cost: optionalNum(),
    image_output_cost: optionalNum(),
    cache_creation_cost: optionalNum(),
    cache_read_cost: optionalNum(),
    total_cost: optionalNum(),
    actual_cost: optionalNum(),
    multiplier: optionalNum(),
    cache_cost_details: z.array(CustomerCostCacheDetailSchema).optional(),
    image_minimum_charge: optionalNum(),
    image_minimum_charge_adjustment: optionalNum(),
    probe_penalty: CustomerCostProbePenaltySchema.nullish().catch(null),
  })
  .nullish()
  .catch(null);

export type CustomerCostDetails = NonNullable<
  z.output<typeof CustomerCostDetailsSchema>
>;

const QueueTimingSchema = z
  .object({
    status: str(),
    server_first_token_ms: optionalNum(),
    server_duration_ms: optionalNum(),
  })
  .nullish()
  .catch(null);

const BaseUsageLogSchema = z
  .object({
    id: num(),
    request_id: str(),
    api_key_id: optionalNum(),
    api_key: NamedSchema,
    group_id: optionalNum(),
    group: NamedSchema,
    model: str(),
    response_model: optionalStr(),
    reasoning_effort: optionalStr(),
    service_tier: optionalStr(),
    billing_tier: optionalStr(),
    inbound_endpoint: optionalStr(),
    request_type: optionalStr(),
    stream: bool(),
    native_compaction_v2: bool(),
    billing_mode: optionalStr(),
    billing_type: num(),
    input_tokens: num(),
    output_tokens: num(),
    cache_creation_tokens: num(),
    cache_read_tokens: num(),
    cache_creation_5m_tokens: num(),
    cache_creation_1h_tokens: num(),
    cache_creation_30m_tokens: num(),
    cache_creation_12h_tokens: num(),
    cache_ttl_overridden: bool(),
    image_count: num(),
    image_size: optionalStr(),
    image_input_size: optionalStr(),
    image_output_size: optionalStr(),
    image_size_source: optionalStr(),
    image_size_breakdown: z
      .record(z.string(), z.number())
      .nullish()
      .catch(null),
    image_input_tokens: num(),
    image_output_tokens: num(),
    input_cost: num(),
    output_cost: num(),
    cache_creation_cost: num(),
    cache_read_cost: num(),
    image_input_cost: num(),
    image_output_cost: num(),
    total_cost: num(),
    actual_cost: num(),
    net_actual_cost: optionalNum(),
    refunded_amount: optionalNum(),
    refund_status: optionalStr(),
    rate_multiplier: num(1),
    long_context_billing_applied: bool(),
    customer_cost_details: CustomerCostDetailsSchema,
    duration_ms: optionalNum(),
    first_token_ms: optionalNum(),
    first_frame_ms: optionalNum(),
    queue_timing: QueueTimingSchema,
    ip_address: optionalStr(),
    user_agent: optionalStr(),
    created_at: str(),
  })
  .transform((log) => ({
    id: log.id,
    requestId: log.request_id,
    apiKeyId: log.api_key_id,
    apiKeyName: log.api_key?.name || null,
    groupId: log.group_id,
    groupName: log.group?.name || null,
    model: log.model,
    responseModel: log.response_model?.trim() || null,
    reasoningEffort: log.reasoning_effort,
    serviceTier: log.service_tier,
    billingTier: log.billing_tier,
    endpoint: log.inbound_endpoint,
    requestType: log.request_type,
    stream: log.stream,
    nativeCompaction: log.native_compaction_v2,
    billingMode: log.billing_mode,
    /** 0 = 余额，1 = 订阅 */
    billingType: log.billing_type,
    inputTokens: log.input_tokens,
    outputTokens: log.output_tokens,
    cacheCreationTokens: log.cache_creation_tokens,
    cacheReadTokens: log.cache_read_tokens,
    cacheCreation: {
      m5: log.cache_creation_5m_tokens,
      h1: log.cache_creation_1h_tokens,
      m30: log.cache_creation_30m_tokens,
      h12: log.cache_creation_12h_tokens,
    },
    cacheTtlOverridden: log.cache_ttl_overridden,
    imageCount: log.image_count,
    imageSize: log.image_size,
    imageInputSize: log.image_input_size,
    imageOutputSize: log.image_output_size,
    imageSizeSource: log.image_size_source,
    imageSizeBreakdown: log.image_size_breakdown ?? null,
    imageInputTokens: log.image_input_tokens,
    imageOutputTokens: log.image_output_tokens,
    inputCost: log.input_cost,
    outputCost: log.output_cost,
    cacheCreationCost: log.cache_creation_cost,
    cacheReadCost: log.cache_read_cost,
    imageInputCost: log.image_input_cost,
    imageOutputCost: log.image_output_cost,
    /** 按标准价算的（打折前） */
    totalCost: log.total_cost,
    /** 实际扣的（退款前） */
    actualCost: log.actual_cost,
    netActualCost: log.net_actual_cost,
    refundedAmount: log.refunded_amount,
    refundStatus: log.refund_status,
    rateMultiplier: log.rate_multiplier,
    longContext: log.long_context_billing_applied,
    customerCostDetails: log.customer_cost_details ?? null,
    durationMs: log.duration_ms,
    firstTokenMs: log.first_token_ms,
    firstFrameMs: log.first_frame_ms,
    queueTiming: log.queue_timing
      ? {
          measured: log.queue_timing.status === "measured",
          serverFirstTokenMs: log.queue_timing.server_first_token_ms,
          serverDurationMs: log.queue_timing.server_duration_ms,
        }
      : null,
    ipAddress: log.ip_address,
    userAgent: log.user_agent,
    createdAt: log.created_at,
  }));

/**
 * 一条明细。upstreamResponseModel 是上游实际回应的模型：网关只在站点开了
 * usage_show_upstream_response_model_to_users 时才给用户这一项（导出 CSV 用）。
 */
export type UsageLog = z.output<typeof BaseUsageLogSchema> & {
  upstreamResponseModel?: string | null;
};

export const UsageLogSchema: z.ZodType<UsageLog> = BaseUsageLogSchema.and(
  z.object({ upstream_response_model: optionalStr() }),
).transform(({ upstream_response_model, ...log }) => ({
  ...log,
  upstreamResponseModel: upstream_response_model?.trim() || null,
}));

/** 导出 CSV 用的明细（同 UsageLog） */
export type UsageExportLog = UsageLog;

const UsageTimingStageSchema = z
  .object({
    name: str(),
    label: optionalStr(),
    start_ms: optionalNum(),
    duration_ms: optionalNum(),
  })
  .transform((stage) => ({
    name: stage.name,
    label: stage.label ?? null,
    startMs: stage.start_ms ?? null,
    durationMs: stage.duration_ms ?? null,
  }));

const UsageTimingSpanSchema = z.object({
  name: str(),
  start_ms: num(),
  end_ms: num(),
  attempt: optionalNum(),
});

const UsageTimingAttemptSchema = z.object({
  kind: optionalStr(),
  number: num(),
  start_ms: num(),
  end_ms: optionalNum(),
  status: optionalNum(),
  events: z
    .record(z.string(), num())
    .nullish()
    .catch(null),
});

const UsageTimingTraceSchema = z.object({
  trace_id: optionalStr(),
  total_ms: optionalNum(),
  body_read_ms: optionalNum(),
  downstream_write_ms: optionalNum(),
  events: z
    .record(z.string(), num())
    .nullish()
    .catch(null),
  spans: list(UsageTimingSpanSchema),
  attempts: list(UsageTimingAttemptSchema),
});

export type UsageTimingStage = z.output<typeof UsageTimingStageSchema>;

function stagesFromLiveTrace(
  trace: z.output<typeof UsageTimingTraceSchema>,
): UsageTimingStage[] {
  const fromSpans: UsageTimingStage[] = [];
  for (const span of trace.spans) {
    const dur = span.end_ms - span.start_ms;
    if (!span.name || !Number.isFinite(dur) || dur <= 0) continue;
    fromSpans.push({
      name: span.name,
      label:
        span.attempt && span.attempt > 1
          ? `${span.name} #${span.attempt}`
          : null,
      startMs: Math.max(0, span.start_ms),
      durationMs: dur,
    });
  }
  if (fromSpans.length > 0) return fromSpans;

  const fromAttempts: UsageTimingStage[] = [];
  if (trace.body_read_ms != null && trace.body_read_ms > 0) {
    fromAttempts.push({
      name: "body_read",
      label: null,
      startMs: 0,
      durationMs: trace.body_read_ms,
    });
  }
  for (const attempt of trace.attempts) {
    const endMs = attempt.end_ms;
    if (endMs == null || endMs <= attempt.start_ms) continue;
    const dur = endMs - attempt.start_ms;
    const firstByte =
      attempt.events?.first_content_ms ??
      attempt.events?.first_token_ms ??
      attempt.events?.headers_ms ??
      null;
    if (
      firstByte != null &&
      firstByte > attempt.start_ms &&
      firstByte < endMs
    ) {
      fromAttempts.push({
        name: "upstream",
        label: attempt.number > 1 ? `upstream #${attempt.number}` : null,
        startMs: Math.max(0, attempt.start_ms),
        durationMs: firstByte - attempt.start_ms,
      });
      fromAttempts.push({
        name: "stream",
        label: attempt.number > 1 ? `stream #${attempt.number}` : null,
        startMs: Math.max(0, firstByte),
        durationMs: endMs - firstByte,
      });
    } else {
      fromAttempts.push({
        name: attempt.kind || "upstream",
        label:
          attempt.number > 1
            ? `${attempt.kind || "attempt"} #${attempt.number}`
            : null,
        startMs: Math.max(0, attempt.start_ms),
        durationMs: dur,
      });
    }
  }
  if (trace.downstream_write_ms != null && trace.downstream_write_ms > 0) {
    const startMs = Math.max(
      0,
      (trace.total_ms ?? 0) - trace.downstream_write_ms,
    );
    fromAttempts.push({
      name: "stream",
      label: null,
      startMs,
      durationMs: trace.downstream_write_ms,
    });
  }
  return fromAttempts;
}

export const UsageTimingSchema = z
  .object({
    total_ms: optionalNum(),
    duration_ms: optionalNum(),
    end_to_end_ms: optionalNum(),
    ttft_ms: optionalNum(),
    first_token_ms: optionalNum(),
    queue_ms: optionalNum(),
    queue_wait_ms: optionalNum(),
    upstream_wait_ms: optionalNum(),
    upstream_first_byte_ms: optionalNum(),
    stream_ms: optionalNum(),
    streaming_ms: optionalNum(),
    attempts: optionalNum(),
    stages: list(UsageTimingStageSchema),
    traces: list(UsageTimingTraceSchema),
    retention_days: optionalNum(),
  })
  .transform((timing) => {
    const primaryTrace = timing.traces[0];
    const derivedStages =
      timing.stages.length > 0
        ? timing.stages
        : primaryTrace
          ? stagesFromLiveTrace(primaryTrace)
          : [];
    const traceEvents = primaryTrace?.events ?? null;
    const traceTtft =
      traceEvents?.first_visible_ms ??
      traceEvents?.first_content_ms ??
      traceEvents?.first_token_ms ??
      null;
    const totalMs =
      timing.end_to_end_ms ??
      primaryTrace?.total_ms ??
      timing.total_ms ??
      timing.duration_ms ??
      null;
    const attempts =
      timing.attempts ??
      (primaryTrace && primaryTrace.attempts.length > 0
        ? primaryTrace.attempts.length
        : null);
    return {
      totalMs,
      ttftMs: timing.ttft_ms ?? timing.first_token_ms ?? traceTtft,
      queueMs: timing.queue_ms ?? timing.queue_wait_ms ?? null,
      upstreamWaitMs:
        timing.upstream_wait_ms ?? timing.upstream_first_byte_ms ?? null,
      streamMs: timing.stream_ms ?? timing.streaming_ms ?? null,
      attempts,
      stages: derivedStages,
    };
  });

export type UsageTiming = z.output<typeof UsageTimingSchema>;

export const usageLogApi = {
  /** 单条用量明细的耗时拆解瀑布（`GET /api/v1/usage/:id/timing`） */
  timing: (id: number): Promise<UsageTiming> =>
    relayCall("usage.timing" as RelayEndpoint, UsageTimingSchema, {
      path: { id: String(id) },
    }),
};
