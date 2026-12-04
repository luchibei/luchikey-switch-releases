import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import {
  bool,
  list,
  num,
  optionalNum,
  optionalStr,
  page,
  relayCall,
  str,
  type Page,
} from "./relayGateway";

/**
 * 账户用量（网页控制台「使用记录」那一页，原生做）：明细、统计、趋势和分布、错误请求、
 * 单把 Key 的按天用量。日期是本机的 `YYYY-MM-DD`，按 `timezone` 解释，结束日包含当天。
 * 这一组接口在网关共用每分钟约 60 次的限流（超了回 429 和要等的秒数）。
 */

/** 请求方式（网关的 `request_type`；和网页控制台的筛选项一样） */
export const USAGE_REQUEST_TYPES = ["sync", "stream", "ws_v2", "live"] as const;
export type UsageRequestType = (typeof USAGE_REQUEST_TYPES)[number];

/** 计费方式 */
export const USAGE_BILLING_MODES = [
  "token",
  "per_request",
  "image",
  "video",
] as const;
export type UsageBillingMode = (typeof USAGE_BILLING_MODES)[number];

/** 用量的时间段和筛选 */
export interface UsageQuery {
  /** 本机日期 `YYYY-MM-DD` */
  startDate: string;
  /** 本机日期，包含当天 */
  endDate: string;
  /** IANA 时区（如 `Asia/Shanghai`） */
  timezone: string;
  apiKeyId: number | null;
  groupId: number | null;
  /** 请求的模型（精确匹配） */
  model: string | null;
  requestType: UsageRequestType | null;
  billingMode: UsageBillingMode | null;
  /** 计费账户类型：`0` 钱包余额，`1` 订阅套餐 */
  billingType?: 0 | 1 | null;
  /** 只看 Codex 原生压缩的请求 */
  nativeCompaction: boolean;
}

/** 趋势按小时还是按天 */
export type UsageGranularity = "hour" | "day";

function filterQuery(query: UsageQuery): Record<string, string> {
  return {
    start_date: query.startDate,
    end_date: query.endDate,
    timezone: query.timezone,
    ...(query.apiKeyId !== null && { api_key_id: String(query.apiKeyId) }),
    ...(query.groupId !== null && { group_id: String(query.groupId) }),
    ...(query.model && { model: query.model }),
    ...(query.requestType && { request_type: query.requestType }),
    ...(query.billingMode && { billing_mode: query.billingMode }),
    ...(query.billingType !== undefined &&
      query.billingType !== null && {
        billing_type: String(query.billingType),
      }),
    ...(query.nativeCompaction && { native_compaction_v2: "true" }),
  };
}

// ── 一条用量记录 ──────────────────────────────────────────────────────────────

const NamedSchema = z
  .object({ id: num(), name: str() })
  .nullish()
  .transform((value) => value ?? null);

const BaseUsageLogSchema = z
  .object({
    id: num(),
    request_id: str(),
    api_key_id: optionalNum(),
    api_key: NamedSchema,
    group_id: optionalNum(),
    group: NamedSchema,
    model: str(),
    reasoning_effort: optionalStr(),
    service_tier: optionalStr(),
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
    duration_ms: optionalNum(),
    first_token_ms: optionalNum(),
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
    reasoningEffort: log.reasoning_effort,
    serviceTier: log.service_tier,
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
    durationMs: log.duration_ms,
    firstTokenMs: log.first_token_ms,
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

const UsageLogSchema: z.ZodType<UsageLog> = BaseUsageLogSchema.and(
  z.object({ upstream_response_model: optionalStr() }),
).transform(({ upstream_response_model, ...log }) => ({
  ...log,
  upstreamResponseModel: upstream_response_model?.trim() || null,
}));

/** 导出 CSV 用的明细（同 UsageLog） */
export type UsageExportLog = UsageLog;

/**
 * 公开设置里和用量明细显示有关的三个开关（和网页控制台的判断一样）：缓存命中率总开关默认开，
 * 给普通用户看要另开；上游回应模型默认不给用户看。只在用量页自己读，不放进通用的公开设置。
 */
const UsageDisplaySettingsSchema = z
  .object({
    usage_show_cache_rate: bool(true),
    usage_show_cache_rate_to_users: bool(),
    usage_show_upstream_response_model_to_users: bool(),
  })
  .transform((settings) => ({
    /** 用户能看到每条记录的缓存命中率 */
    showCacheRate:
      settings.usage_show_cache_rate && settings.usage_show_cache_rate_to_users,
    /** 用户能看到上游实际回应的模型 */
    showUpstreamResponseModel:
      settings.usage_show_upstream_response_model_to_users,
  }));

export type UsageDisplaySettings = z.output<typeof UsageDisplaySettingsSchema>;

// ── 统计、趋势、分布 ─────────────────────────────────────────────────────────

const StatsSchema = z
  .object({
    total_requests: num(),
    total_input_tokens: num(),
    total_output_tokens: num(),
    total_cache_creation_tokens: num(),
    total_cache_read_tokens: num(),
    total_tokens: num(),
    total_cost: num(),
    total_actual_cost: num(),
    average_duration_ms: num(),
    endpoints: list(
      z.object({
        endpoint: str(),
        requests: num(),
        total_tokens: num(),
        actual_cost: num(),
      }),
    ),
  })
  .transform((stats) => ({
    requests: stats.total_requests,
    inputTokens: stats.total_input_tokens,
    outputTokens: stats.total_output_tokens,
    cacheCreationTokens: stats.total_cache_creation_tokens,
    cacheReadTokens: stats.total_cache_read_tokens,
    totalTokens: stats.total_tokens,
    standardCost: stats.total_cost,
    actualCost: stats.total_actual_cost,
    averageDurationMs: stats.average_duration_ms,
    endpoints: stats.endpoints.map((endpoint) => ({
      name: endpoint.endpoint,
      requests: endpoint.requests,
      totalTokens: endpoint.total_tokens,
      actualCost: endpoint.actual_cost,
    })),
  }));

export type UsageStats = z.output<typeof StatsSchema>;

const TrendPointSchema = z
  .object({
    date: str(),
    requests: num(),
    input_tokens: num(),
    output_tokens: num(),
    cache_creation_tokens: num(),
    cache_read_tokens: num(),
    total_tokens: num(),
    cost: num(),
    actual_cost: num(),
  })
  .transform((point) => ({
    /** 网关给的桶名：按天是 `YYYY-MM-DD`，按小时是 `YYYY-MM-DD HH:00` */
    bucket: point.date,
    requests: point.requests,
    inputTokens: point.input_tokens,
    outputTokens: point.output_tokens,
    cacheCreationTokens: point.cache_creation_tokens,
    cacheReadTokens: point.cache_read_tokens,
    totalTokens: point.total_tokens,
    standardCost: point.cost,
    actualCost: point.actual_cost,
  }));

const ModelShareSchema = z
  .object({
    model: str(),
    requests: num(),
    total_tokens: num(),
    cost: num(),
    actual_cost: num(),
  })
  .transform((model) => ({
    name: model.model,
    requests: model.requests,
    totalTokens: model.total_tokens,
    standardCost: model.cost,
    actualCost: model.actual_cost,
  }));

const GroupShareSchema = z
  .object({
    group_id: optionalNum(),
    group_name: str(),
    requests: num(),
    total_tokens: num(),
    cost: num(),
    actual_cost: num(),
  })
  .transform((group) => ({
    id: group.group_id,
    name: group.group_name,
    requests: group.requests,
    totalTokens: group.total_tokens,
    standardCost: group.cost,
    actualCost: group.actual_cost,
  }));

/** 模型、分组、入口的一行：请求数、tokens、实际花费 */
export interface UsageShare {
  name: string;
  requests: number;
  totalTokens: number;
  actualCost: number;
}

const SnapshotSchema = z
  .object({
    trend: list(TrendPointSchema),
    models: list(ModelShareSchema),
    groups: list(GroupShareSchema),
  })
  .transform((snapshot) => ({
    trend: snapshot.trend,
    models: snapshot.models,
    groups: snapshot.groups,
  }));

export type UsageSnapshot = z.output<typeof SnapshotSchema>;

// ── 错误请求 ─────────────────────────────────────────────────────────────────

/** 错误类别（网关的 `category`） */
export const ERROR_CATEGORIES = [
  "auth",
  "rate_limit",
  "quota",
  "invalid_request",
  "service_unavailable",
  "upstream",
  "transport_error",
  "internal",
  "cyber",
] as const;
export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

/** 筛选里列出的状态码（和网页控制台一样） */
export const ERROR_STATUS_CODES = [
  400, 401, 403, 404, 408, 413, 429, 499, 500, 502, 503, 504, 529,
] as const;

const ErrorFields = {
  id: num(),
  created_at: str(),
  model: str(),
  inbound_endpoint: optionalStr(),
  status_code: num(),
  category: str(),
  platform: optionalStr(),
  message: str(),
  key_name: optionalStr(),
  key_deleted: bool(),
  group_name: optionalStr(),
  client_ip: optionalStr(),
  user_agent: optionalStr(),
};

const toError = (error: {
  id: number;
  created_at: string;
  model: string;
  inbound_endpoint: string | null;
  status_code: number;
  category: string;
  platform: string | null;
  message: string;
  key_name: string | null;
  key_deleted: boolean;
  group_name: string | null;
  client_ip: string | null;
  user_agent: string | null;
}) => ({
  id: error.id,
  createdAt: error.created_at,
  model: error.model,
  endpoint: error.inbound_endpoint,
  statusCode: error.status_code,
  category: error.category,
  platform: error.platform,
  message: error.message,
  keyName: error.key_name,
  keyDeleted: error.key_deleted,
  groupName: error.group_name,
  clientIp: error.client_ip,
  userAgent: error.user_agent,
});

const ErrorRequestSchema = z.object(ErrorFields).transform(toError);

export type ErrorRequest = z.output<typeof ErrorRequestSchema>;

const ErrorDetailSchema = z
  .object({
    ...ErrorFields,
    request_id: optionalStr(),
    upstream_status_code: optionalNum(),
    error_body: str(),
  })
  .transform((detail) => ({
    ...toError(detail),
    requestId: detail.request_id,
    upstreamStatusCode: detail.upstream_status_code,
    errorBody: detail.error_body,
  }));

export type ErrorRequestDetail = z.output<typeof ErrorDetailSchema>;

export interface ErrorQuery {
  startDate: string;
  endDate: string;
  timezone: string;
  apiKeyId: number | null;
  /** 模糊匹配 */
  model: string | null;
  category: ErrorCategory | null;
  statusCode: number | null;
}

// ── 单把 Key 的按天用量 ──────────────────────────────────────────────────────

const KeyDaySchema = z
  .object({
    date: str(),
    requests: num(),
    total_tokens: num(),
    actual_cost: num(),
  })
  .transform((day) => ({
    date: day.date,
    requests: day.requests,
    totalTokens: day.total_tokens,
    actualCost: day.actual_cost,
  }));

const KeyDailySchema = z
  .object({
    items: list(KeyDaySchema),
    start_date: str(),
    end_date: str(),
  })
  .transform((daily) => ({
    days: daily.items,
    startDate: daily.start_date,
    endDate: daily.end_date,
  }));

export type KeyDailyUsage = z.output<typeof KeyDailySchema>;

/**
 * 站长配置的一个联系渠道（微信号、QQ、QQ 群、Telegram、邮箱、链接）。value 是给用户复制的；
 * url 是可选的 https 链接（群邀请等），qrUrl 是可选的二维码图片。各字段没给时都有默认值。
 */
const ContactChannelSchema = z
  .object({
    id: str(),
    type: str(),
    label: str(),
    value: str(),
    url: str(),
    qr_url: str(),
    description: str(),
    primary: bool(),
    enabled: bool(true),
    sort_order: num(),
  })
  .transform((channel) => ({
    id: channel.id.trim(),
    type: channel.type.trim(),
    label: channel.label.trim(),
    value: channel.value.trim(),
    url: channel.url.trim(),
    qrUrl: channel.qr_url.trim(),
    description: channel.description.trim(),
    primary: channel.primary,
    enabled: channel.enabled,
    sortOrder: channel.sort_order,
  }));

export type ContactChannel = z.output<typeof ContactChannelSchema>;

/** 联系渠道列表：认不出的一项单独丢掉，不连累整份公开设置 */
const ContactChannelListSchema = z
  .array(z.unknown())
  .nullish()
  .transform((items) =>
    (items ?? []).flatMap((item) => {
      const parsed = ContactChannelSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    }),
  );

/** 用户看得到的渠道：开着、有能复制或能打开的内容；置顶的在前，其余按站长排的顺序 */
function visibleContactChannels(
  channels: readonly ContactChannel[],
): ContactChannel[] {
  return channels
    .filter((channel) => channel.enabled && (channel.value || channel.url))
    .map((channel, index) => ({ channel, index }))
    .sort(
      (a, b) =>
        Number(b.channel.primary) - Number(a.channel.primary) ||
        a.channel.sortOrder - b.channel.sortOrder ||
        a.index - b.index,
    )
    .map(({ channel }) => channel);
}

/** 网站的公开设置里和用量页有关的（管理员可以关掉「错误请求」） */
/** 网关的公开设置里应用用得上的几个开关（没给时都当没开） */
const PublicSettingsSchema = z
  .object({
    allow_user_view_error_requests: bool(),
    support_ticket_enabled: bool(),
    affiliate_enabled: bool(),
    // 第 4 批：注册、找回密码、两步验证、通行密钥、余额提醒的开关
    registration_enabled: bool(),
    email_verify_enabled: bool(),
    invitation_code_enabled: bool(),
    promo_code_enabled: bool(),
    password_reset_enabled: bool(),
    registration_email_suffix_whitelist: list(z.string()),
    registration_email_domain_quota_enabled: bool(),
    lottery_affiliate_compat_enabled: bool(),
    totp_enabled: bool(),
    passkey_enabled: bool(),
    turnstile_enabled: bool(),
    tencent_captcha_enabled: bool(),
    aliyun_captcha_enabled: bool(),
    backend_mode_enabled: bool(),
    balance_low_notify_enabled: bool(),
    balance_low_notify_threshold: num(),
    contact_info: str(),
    // 第 5 批：状态监控、模型广场、订阅、支付、MCP 接入、文档与服务器时区
    channel_monitor_enabled: bool(),
    channel_monitor_mode: str("v1"),
    // 渠道监控 V2：隐藏吞吐（网关缺省就隐藏，读不到时也按隐藏）与隐藏用户排行
    channel_monitor_hide_throughput: bool(true),
    channel_monitor_hide_user_ranking: bool(false),
    pelican_showcase_enabled: bool(),
    model_plaza_enabled: bool(),
    model_plaza_require_auth: bool(),
    subscription_enabled: bool(),
    payment_enabled: bool(),
    payment_balance_disabled: bool(),
    mcp_enabled: bool(),
    doc_url: str(),
    server_timezone: str(),
    server_utc_offset: str(),
    // 体验对齐：抽奖开关、结构化联系渠道与服务时间、站点给用户看的 API 地址
    lottery_enabled: bool(),
    contact_channels: ContactChannelListSchema,
    contact_service_hours: str(),
    api_base_url: str(),
  })
  .transform((settings) => ({
    errorRequestsVisible: settings.allow_user_view_error_requests,
    /** 工单 */
    supportTicketsEnabled: settings.support_ticket_enabled,
    /** 邀请返利 */
    affiliateEnabled: settings.affiliate_enabled,
    /** 开放注册（站点只给 API 用、不开放注册时都是 false） */
    registrationEnabled:
      settings.registration_enabled && !settings.backend_mode_enabled,
    /** 注册要邮箱验证码 */
    emailVerifyEnabled: settings.email_verify_enabled,
    /** 注册必须填邀请码 */
    invitationCodeEnabled: settings.invitation_code_enabled,
    /** 注册时可以填优惠码 */
    promoCodeEnabled: settings.promo_code_enabled,
    /** 能用邮件重设密码（网关要邮件验证和重设两个开关都开，且没开仅 API 后端模式） */
    passwordResetEnabled:
      settings.password_reset_enabled &&
      settings.email_verify_enabled &&
      !settings.backend_mode_enabled,
    /** 只允许这些后缀的邮箱注册（空的是不限） */
    emailSuffixWhitelist: settings.registration_email_suffix_whitelist,
    /** 「域名限量注册」：白名单外的域名也能注册（网关判定），这时不在本机预检后缀 */
    emailDomainQuotaEnabled: settings.registration_email_domain_quota_enabled,
    /** 邀请码和推荐人的邀请返利码可以一起用（没开时开了邀请码就不让填推荐人） */
    lotteryAffiliateCompatEnabled: settings.lottery_affiliate_compat_enabled,
    /** 站点开了两步验证功能 */
    totpEnabled: settings.totp_enabled,
    /** 站点开了通行密钥 */
    passkeyEnabled: settings.passkey_enabled,
    /**
     * 注册、发验证码、找回密码要过外部人机验证（Turnstile、腾讯、阿里云）：应用里做不了，
     * 这时这几件事改在网页上做
     */
    externalCaptcha:
      settings.turnstile_enabled ||
      settings.tencent_captcha_enabled ||
      settings.aliyun_captcha_enabled,
    /** 站点开了余额不足提醒 */
    balanceLowNotifyEnabled: settings.balance_low_notify_enabled,
    /** 站点默认的提醒阈值（美元） */
    balanceLowNotifyThreshold: settings.balance_low_notify_threshold,
    /** 站长写的联系方式（客服 QQ 群、微信……；没写时空串） */
    contactInfo: settings.contact_info.trim(),
    /** 服务 / 渠道状态监控总开关与模式（v1 / v2 / v3） */
    channelMonitorEnabled: settings.channel_monitor_enabled,
    channelMonitorMode: settings.channel_monitor_mode,
    /** V2 分析视图不显示每秒 Token 和 RPM（网关这时也把 rpm/tpm 清零） */
    channelMonitorHideThroughput: settings.channel_monitor_hide_throughput,
    /** V2 不提供用户排行 */
    channelMonitorHideUserRanking: settings.channel_monitor_hide_user_ranking,
    /** 鹈鹕测智作品展示页开关（仅外跳浏览器） */
    pelicanShowcaseEnabled: settings.pelican_showcase_enabled,
    /** 模型广场开关与是否要求登录 */
    modelPlazaEnabled: settings.model_plaza_enabled,
    modelPlazaRequireAuth: settings.model_plaza_require_auth,
    /** 订阅中心开关（线上可能为 false） */
    subscriptionEnabled: settings.subscription_enabled,
    /** 在线支付与余额直充关闭开关 */
    paymentEnabled: settings.payment_enabled,
    paymentBalanceDisabled: settings.payment_balance_disabled,
    /** MCP 接入与 OAuth 授权开关 */
    mcpEnabled: settings.mcp_enabled,
    /** 动态文档地址（前端须校 https:// 后使用，空时回退 EDITION.docsUrl） */
    docUrl: settings.doc_url.trim(),
    /** 网关服务器时区 */
    serverTimezone: settings.server_timezone.trim(),
    serverUtcOffset: settings.server_utc_offset.trim(),
    /** 抽奖（网关开了抽奖功能） */
    lotteryEnabled: settings.lottery_enabled,
    /** 联系客服的渠道（已过滤掉关着的、空的；置顶在前） */
    contactChannels: visibleContactChannels(settings.contact_channels),
    /** 客服服务时间（站长写的一句话；没写时空串） */
    contactServiceHours: settings.contact_service_hours.trim(),
    /** 站点给用户看的 API 地址（「在其他软件里使用」用；空时用应用内置的网关地址） */
    apiBaseUrl: settings.api_base_url.trim(),
  }));

export type GatewaySettings = z.output<typeof PublicSettingsSchema>;

/** 明细每页多少条（网关上限 1000；导出时用最大的） */
export const USAGE_PAGE_SIZE = 50;
export const USAGE_EXPORT_PAGE_SIZE = 1000;
/** 错误请求每页最多 100 条 */
export const ERROR_PAGE_SIZE = 50;
/** 单把 Key 看多少天（网关 1–90） */
export const KEY_DAILY_DAYS = 30;

export const usageApi = {
  list: (
    query: UsageQuery,
    pageNumber: number,
    pageSize = USAGE_PAGE_SIZE,
    order: "asc" | "desc" = "desc",
  ): Promise<Page<UsageLog>> =>
    relayCall("usage.list", page(UsageLogSchema), {
      query: {
        ...filterQuery(query),
        page: String(pageNumber),
        page_size: String(pageSize),
        sort_by: "created_at",
        sort_order: order,
      },
    }),

  stats: (query: UsageQuery): Promise<UsageStats> =>
    relayCall("usage.stats", StatsSchema, { query: filterQuery(query) }),

  /** 趋势 + 模型分布 + 分组分布，一次请求（省限流额度） */
  snapshot: (
    query: UsageQuery,
    granularity: UsageGranularity,
  ): Promise<UsageSnapshot> =>
    relayCall("usage.snapshot", SnapshotSchema, {
      query: {
        ...filterQuery(query),
        granularity,
        include_trend: "true",
        include_model_stats: "true",
        include_group_stats: "true",
      },
    }),

  errors: (
    query: ErrorQuery,
    pageNumber: number,
  ): Promise<Page<ErrorRequest>> =>
    relayCall("usage.errors", page(ErrorRequestSchema), {
      query: {
        start_date: query.startDate,
        end_date: query.endDate,
        timezone: query.timezone,
        ...(query.apiKeyId !== null && { api_key_id: String(query.apiKeyId) }),
        ...(query.model && { model: query.model }),
        ...(query.category && { category: query.category }),
        ...(query.statusCode !== null && {
          status_code: String(query.statusCode),
        }),
        page: String(pageNumber),
        page_size: String(ERROR_PAGE_SIZE),
        sort_by: "created_at",
        sort_order: "desc",
      },
    }),

  errorDetail: (id: number): Promise<ErrorRequestDetail> =>
    relayCall("usage.errorDetail", ErrorDetailSchema, {
      path: { id: String(id) },
    }),

  keyDaily: (
    id: number,
    timezone: string,
    days = KEY_DAILY_DAYS,
  ): Promise<KeyDailyUsage> =>
    relayCall("keys.dailyUsage", KeyDailySchema, {
      path: { id: String(id) },
      query: { days: String(days), timezone },
    }),

  publicSettings: () => relayCall("settings.public", PublicSettingsSchema),

  /** 用量明细的显示开关（缓存命中率、上游回应模型） */
  displaySettings: (): Promise<UsageDisplaySettings> =>
    relayCall("settings.public", UsageDisplaySettingsSchema),

  /** 弹出保存对话框写 CSV；用户取消时 null，否则是保存的路径 */
  saveCsv: (defaultName: string, content: string): Promise<string | null> =>
    invoke<string | null>("relay_save_csv", { defaultName, content }),
};
