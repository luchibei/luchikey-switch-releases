import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { relayAccountApi, type SavedFileResult } from "./relayAccount";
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
import { UsageLogSchema, type UsageLog } from "./relayUsageLog";

export type {
  CustomerCostDetails,
  UsageExportLog,
  UsageLog,
} from "./relayUsageLog";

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
  /** 本机日期 `YYYY-MM-DD` 或 RFC3339 时间戳（如近 24 小时精确窗口） */
  startDate: string;
  /** 本机日期（包含当天）或 RFC3339 时间戳 */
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

export function usageFilterQuery(query: UsageQuery): Record<string, string> {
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

/**
 * 公开设置里和用量明细显示有关的开关（和网页控制台的判断一样）：缓存命中率总开关默认开，
 * 给普通用户看要另开；上游回应模型默认不给用户看；长上下文徽标默认显示。只在用量页自己读，不放进通用的公开设置。
 */
const UsageDisplaySettingsSchema = z
  .object({
    usage_show_cache_rate: bool(true),
    usage_show_cache_rate_to_users: bool(),
    usage_show_upstream_response_model_to_users: bool(),
    usage_show_long_context_badge: bool(true),
  })
  .transform((settings) => ({
    /** 用户能看到每条记录的缓存命中率 */
    showCacheRate:
      settings.usage_show_cache_rate && settings.usage_show_cache_rate_to_users,
    /** 用户能看到上游实际回应的模型 */
    showUpstreamResponseModel:
      settings.usage_show_upstream_response_model_to_users,
    /** 用户能看到长上下文徽标 */
    showLongContextBadge: settings.usage_show_long_context_badge,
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
        cost: num(),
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
      standardCost: endpoint.cost,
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

/** 模型、分组、入口的一行：请求数、tokens、标准价、实际花费 */
export interface UsageShare {
  name: string;
  requests: number;
  totalTokens: number;
  standardCost: number;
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

const DashboardModelsSchema = z.union([
  z
    .object({
      models: list(ModelShareSchema),
      items: list(ModelShareSchema),
    })
    .transform((d) => (d.models.length > 0 ? d.models : d.items)),
  list(ModelShareSchema),
]);

export interface DashboardModelsParams {
  startDate?: string;
  endDate?: string;
  timezone?: string;
}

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

/** 响应头已发送后流失败时，客户端实际收到的 HTTP 状态码 */
export const ERROR_STATUS_STREAM_FAILURE = 200;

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
  request_type: optionalNum(),
  stream: bool(),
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
  request_type: number | null;
  stream: boolean;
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
  requestType: error.request_type,
  stream: error.stream,
});

const ErrorRequestSchema = z.object(ErrorFields).transform(toError);

export type ErrorRequest = z.output<typeof ErrorRequestSchema>;

const ErrorDetailSchema = z
  .object({
    ...ErrorFields,
    request_id: optionalStr(),
    upstream_status_code: optionalNum(),
    error_body: str(),
    reset_reason: optionalStr(),
  })
  .transform((detail) => ({
    ...toError(detail),
    requestId: detail.request_id,
    upstreamStatusCode: detail.upstream_status_code,
    errorBody: detail.error_body,
    resetReason: detail.reset_reason,
  }));

export type ErrorRequestDetail = z.output<typeof ErrorDetailSchema>;

export type ErrorSortField = "created_at" | "model" | "status_code";

export interface ErrorSort {
  by: ErrorSortField;
  order: "asc" | "desc";
}

export const DEFAULT_ERROR_SORT: ErrorSort = {
  by: "created_at",
  order: "desc",
};

export interface ErrorQuery {
  startDate: string;
  endDate: string;
  timezone: string;
  apiKeyId: number | null;
  /** 模糊匹配 */
  model: string | null;
  category: ErrorCategory | null;
  statusCode: number | null;
  sort?: ErrorSort;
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

/** 可选布尔：区分网关未下发与显式 false（如 WeChat OAuth 显式端开关兜底判断） */
const optionalBool = () =>
  z.union([z.boolean(), z.null(), z.undefined()]).optional().catch(undefined);

const CustomEndpointSchema = z
  .object({
    name: str(),
    endpoint: str(),
    description: str(),
  })
  .transform((item) => ({
    name: item.name.trim(),
    endpoint: item.endpoint.trim().replace(/\/+$/, ""),
    description: item.description.trim(),
  }));

export type RelayCustomEndpoint = z.output<typeof CustomEndpointSchema>;

const CustomEndpointsSettingsSchema = z
  .object({
    custom_endpoints: z
      .array(z.unknown())
      .nullish()
      .transform((items) =>
        (items ?? []).flatMap((item) => {
          const parsed = CustomEndpointSchema.safeParse(item);
          return parsed.success && parsed.data.endpoint ? [parsed.data] : [];
        }),
      ),
  })
  .transform((d) => d.custom_endpoints);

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
    catfk_enabled: bool(),
    mcp_enabled: bool(),
    doc_url: str(),
    server_timezone: str(),
    server_utc_offset: str(),
    // 体验对齐：抽奖开关、结构化联系渠道与服务时间、站点给用户看的 API 地址
    lottery_enabled: bool(),
    contact_channels: ContactChannelListSchema,
    contact_service_hours: str(),
    api_base_url: str(),
    custom_endpoints: z.unknown().optional(),
    github_oauth_enabled: bool(),
    google_oauth_enabled: bool(),
    linuxdo_oauth_enabled: bool(),
    wechat_oauth_enabled: bool(),
    wechat_oauth_open_enabled: optionalBool(),
    wechat_oauth_mp_enabled: optionalBool(),
    qq_oauth_enabled: bool(),
    dingtalk_oauth_enabled: bool(),
    oidc_oauth_enabled: bool(),
    oidc_oauth_provider_name: str(),
    codex_image_fallback_enabled: bool(),
    codex_image_fallback_group_name: optionalStr(),
    codex_image_fallback_price: optionalNum(),
    // v1.0.54 网页对齐开关（老网关缺省时 api_key_multi_group_enabled 默认 true）
    invoice_enabled: bool(),
    available_channels_enabled: bool(),
    model_plaza_mode: str("v1"),
    api_key_multi_group_enabled: bool(true),
    agent_reseller_enabled: bool(),
    video_tasks_enabled: bool(),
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
    /** 卡网充值入口开关（仅当公开设置明确开启时展示） */
    catfkEnabled: settings.catfk_enabled,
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
    /** 站点配置的多端点列表（「在其他软件里使用」线路切换与测速用） */
    customEndpoints: CustomEndpointsSettingsSchema.parse({
      custom_endpoints: settings.custom_endpoints,
    }),
    /** GitHub / Google / QQ / 其他第三方登录开关（仅 API 后端模式关闭时有效） */
    githubOAuthEnabled:
      settings.github_oauth_enabled && !settings.backend_mode_enabled,
    googleOAuthEnabled:
      settings.google_oauth_enabled && !settings.backend_mode_enabled,
    qqOAuthEnabled: settings.qq_oauth_enabled && !settings.backend_mode_enabled,
    otherOAuthProviders: (() => {
      if (settings.backend_mode_enabled) return [];
      const list: Array<"linuxdo" | "wechat" | "dingtalk" | "oidc"> = [];
      if (settings.linuxdo_oauth_enabled) list.push("linuxdo");
      const hasExplicitWeChat =
        typeof settings.wechat_oauth_open_enabled === "boolean" ||
        typeof settings.wechat_oauth_mp_enabled === "boolean";
      const wechatEnabled = hasExplicitWeChat
        ? settings.wechat_oauth_open_enabled === true ||
          settings.wechat_oauth_mp_enabled === true
        : settings.wechat_oauth_enabled;
      if (wechatEnabled) {
        list.push("wechat");
      }
      if (settings.dingtalk_oauth_enabled) list.push("dingtalk");
      if (settings.oidc_oauth_enabled) list.push("oidc");
      return list;
    })(),
    oidcProviderName:
      settings.oidc_oauth_provider_name
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 32) || "OIDC",
    codexImageFallbackEnabled: settings.codex_image_fallback_enabled,
    codexImageFallbackGroupName:
      settings.codex_image_fallback_group_name?.trim() || null,
    codexImageFallbackPrice: settings.codex_image_fallback_price ?? null,
    /** 自助开票功能开关 */
    invoiceEnabled: settings.invoice_enabled,
    /** 可用渠道页签开关（线上无渠道行时默认关闭） */
    availableChannelsEnabled: settings.available_channels_enabled,
    /** 模型广场模式（v1 / v2） */
    modelPlazaMode: settings.model_plaza_mode,
    /** API Key 多分组开关（老网关未下发时默认开启） */
    apiKeyMultiGroupEnabled: settings.api_key_multi_group_enabled,
    /** 代理商分销门户开关 */
    agentResellerEnabled: settings.agent_reseller_enabled,
    /** 视频任务历史开关 */
    videoTasksEnabled: settings.video_tasks_enabled,
  }));

export type GatewaySettings = z.output<typeof PublicSettingsSchema>;

/** 明细每页多少条（网关上限 100；导出时用最大的） */
export const USAGE_PAGE_SIZE = 50;
export const USAGE_EXPORT_PAGE_SIZE = 100;
/** 错误请求每页最多 100 条 */
export const ERROR_PAGE_SIZE = 50;
/** 单把 Key 看多少天（网关 1–90） */
export const KEY_DAILY_DAYS = 30;

export type UsageSortField = "created_at" | "model" | "actual_cost";

export interface UsageListCursor {
  exportById?: boolean;
  exportBeforeId?: number | null;
}

export interface UsageSort {
  by: UsageSortField;
  order: "asc" | "desc";
}

export const DEFAULT_USAGE_SORT: UsageSort = {
  by: "created_at",
  order: "desc",
};

export type ExportUsageCsvResult = SavedFileResult;

export const usageApi = {
  list: (
    query: UsageQuery,
    pageNumber: number,
    pageSize = USAGE_PAGE_SIZE,
    sort: UsageSort = DEFAULT_USAGE_SORT,
    cursor?: UsageListCursor,
  ): Promise<Page<UsageLog>> =>
    relayCall("usage.list", page(UsageLogSchema), {
      query: {
        ...usageFilterQuery(query),
        page: String(pageNumber),
        page_size: String(pageSize),
        sort_by: sort.by,
        sort_order: sort.order,
        ...(cursor?.exportById && { export_by_id: "true" }),
        ...(cursor?.exportBeforeId != null &&
          cursor.exportBeforeId > 0 && {
            export_before_id: String(cursor.exportBeforeId),
          }),
      },
    }),

  stats: (query: UsageQuery): Promise<UsageStats> =>
    relayCall("usage.stats", StatsSchema, { query: usageFilterQuery(query) }),

  /** 首页 / 概览的模型消耗分布 */
  dashboardModels: (params?: DashboardModelsParams): Promise<UsageShare[]> => {
    const query: Record<string, string> = {};
    if (params?.startDate) query.start_date = params.startDate;
    if (params?.endDate) query.end_date = params.endDate;
    if (params?.timezone) query.timezone = params.timezone;
    return relayCall(
      "usage.dashboardModels",
      DashboardModelsSchema,
      Object.keys(query).length > 0 ? { query } : undefined,
    );
  },

  /** 趋势 + 模型分布 + 分组分布，一次请求（省限流额度） */
  snapshot: (
    query: UsageQuery,
    granularity: UsageGranularity,
  ): Promise<UsageSnapshot> =>
    relayCall("usage.snapshot", SnapshotSchema, {
      query: {
        ...usageFilterQuery(query),
        granularity,
        include_trend: "true",
        include_model_stats: "true",
        include_group_stats: "true",
      },
    }),

  errors: (
    query: ErrorQuery,
    pageNumber: number,
    pageSize = ERROR_PAGE_SIZE,
  ): Promise<Page<ErrorRequest>> => {
    const sort = query.sort ?? DEFAULT_ERROR_SORT;
    return relayCall("usage.errors", page(ErrorRequestSchema), {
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
        page_size: String(pageSize),
        sort_by: sort.by,
        sort_order: sort.order,
      },
    });
  },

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

  /** 站点配置的多端点列表（「在其他软件里使用」线路切换与测速用） */
  customEndpoints: (): Promise<RelayCustomEndpoint[]> =>
    relayCall("settings.public", CustomEndpointsSettingsSchema),

  /** 单次请求由网关服务端导出 CSV 并弹出保存对话框 */
  exportCsv: (query: UsageQuery): Promise<ExportUsageCsvResult> =>
    relayAccountApi.exportUsageCsv(usageFilterQuery(query)),

  /** 弹出保存对话框写 CSV；用户取消时 null，否则是保存的路径 */
  saveCsv: (defaultName: string, content: string): Promise<string | null> =>
    invoke<string | null>("relay_save_csv", { defaultName, content }),
};
