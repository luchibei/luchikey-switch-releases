import type { TFunction } from "i18next";
import type { ErrorRequestDetail, UsageLog } from "@/lib/api/relayUsage";
import type { FocusKeyField } from "../keys/focusKeyIntent";

/** 有文案的请求方式（网关还可能给别的值：归到「其他」） */
const KNOWN_REQUEST_TYPES = [
  "sync",
  "stream",
  "ws_v2",
  "live",
  "cyber",
] as const;
export type RequestTypeLabel = (typeof KNOWN_REQUEST_TYPES)[number] | "unknown";

/** 这条记录的请求方式：网关给了 `request_type` 用它，老记录按 `stream` 判断 */
export function requestTypeOf(
  log: Pick<UsageLog, "requestType" | "stream">,
): RequestTypeLabel {
  const type = log.requestType?.trim().toLowerCase();
  if (!type || type === "unknown") return log.stream ? "stream" : "sync";
  return (KNOWN_REQUEST_TYPES as readonly string[]).includes(type)
    ? (type as RequestTypeLabel)
    : "unknown";
}

const ERROR_REQUEST_TYPE_MAP: Readonly<Record<number, RequestTypeLabel>> = {
  1: "sync",
  2: "stream",
  3: "ws_v2",
  4: "cyber",
  5: "live",
};

/** 错误请求的请求方式：数字 1..5 映射，0/缺失按 stream 回退，都缺则 null */
export function errorRequestType(
  requestType: number | null | undefined,
  stream: boolean | null | undefined,
): RequestTypeLabel | null {
  if (requestType !== null && requestType !== undefined) {
    const mapped = ERROR_REQUEST_TYPE_MAP[requestType];
    if (mapped) return mapped;
  }
  if (typeof stream === "boolean") return stream ? "stream" : "sync";
  return null;
}

/** HTTP 499：客户端主动取消/连接提前断开（v2.30.5 新增） */
export const CLIENT_DISCONNECTED_STATUS_CODE = 499;

export function isClientDisconnectedStatus(code?: number | null): boolean {
  return code === CLIENT_DISCONNECTED_STATUS_CODE;
}

/** 错误请求状态码的颜色：5xx 红、其余黄 */
export function statusTone(code: number): "exhausted" | "warn" {
  return code >= 500 ? "exhausted" : "warn";
}

/**
 * 格式化错误状态码展示文案（对齐 `sub2api/frontend/src/utils/errorBadges.ts`）。
 * HTTP 499 显示专属「499 客户端断开」标签。
 */
export function formatErrorStatusLabel(
  code: number | null | undefined,
  t: TFunction,
): string {
  if (!code) return "—";
  if (isClientDisconnectedStatus(code)) {
    return t("luchikey.usageErrors.status499Badge");
  }
  return String(code);
}

const GENERIC_CLIENT_DISCONNECTED_MESSAGES = new Set([
  "context canceled",
  "request canceled",
  "request cancelled",
  "client canceled",
  "client cancelled",
  "client closed request",
  "client disconnected",
]);

function isGenericClientDisconnectedMessage(message: string): boolean {
  return GENERIC_CLIENT_DISCONNECTED_MESSAGES.has(message.toLowerCase());
}

/**
 * 格式化错误消息：状态码 499 且消息为空或通用取消串（如 `context canceled`）时，
 * 返回面向用户的清晰说明（对齐 `formatErrorMessageForStatus`）。
 */
export function formatErrorMessageForStatus(
  statusCode: number | null | undefined,
  message: string | null | undefined,
  t: TFunction,
): string {
  const trimmed = (message ?? "").trim();
  if (
    isClientDisconnectedStatus(statusCode) &&
    (!trimmed || isGenericClientDisconnectedMessage(trimmed))
  ) {
    return t("luchikey.usageErrors.status499Label");
  }
  return trimmed;
}

const KNOWN_ERROR_HINT_CODES = new Set([
  "400",
  "401",
  "403",
  "404",
  "408",
  "413",
  "429",
  "499",
]);

const IP_RESTRICTION_PATTERN =
  /\bip\b|ip\s*(whitelist|blacklist|restrict|denied)|your ip is/i;

/** 是否命中「分组/模型访问受限」错误（用于在详情页展示查看可用模型 / 切换分组引导） */
export function isGroupRestrictedError(
  detail: Pick<
    ErrorRequestDetail,
    "category" | "statusCode" | "message" | "errorBody"
  >,
): boolean {
  const code = Number(detail.statusCode || 0);
  const rawMsg = `${detail.message || ""} ${detail.errorBody || ""}`;
  const msg = rawMsg.toLowerCase();
  const isImageGen =
    code === 403 &&
    (msg.includes("image generation") || msg.includes("image_gen"));
  const isBalance =
    (code === 402 || code === 403 || code === 429) &&
    (msg.includes("balance") ||
      msg.includes("insufficient") ||
      msg.includes("quota") ||
      detail.category === "quota");
  const isIp =
    code === 403 &&
    (IP_RESTRICTION_PATTERN.test(msg) ||
      msg.includes("whitelist") ||
      msg.includes("blacklist"));
  const isConcurrency =
    msg.includes("concurrency") || msg.includes("concurrent");
  if (isImageGen || isBalance || isIp || isConcurrency) return false;
  const mentionsGroupOrPolicy =
    msg.includes("group") ||
    msg.includes("分组") ||
    msg.includes("not allowed") ||
    msg.includes("not permitted") ||
    msg.includes("access denied") ||
    msg.includes("无权") ||
    msg.includes("不允许") ||
    msg.includes("not enabled for");
  if (code === 403) return true;
  if (code === 404 && mentionsGroupOrPolicy) return true;
  return false;
}

/**
 * 错误详情的排查建议 i18n key（按内容规则与状态码优先级匹配，对齐 `UserErrorDetailModal.vue:269-350`）：
 * 1) 优先识别 `499` / `client_cancelled`（必须排在 `transport_error` 之前！）
 * 2) 识别 `transport_error` 与第三方供应商泄露清洗
 * 3) 覆盖 Key 过期、订阅异常、内容审核、上下文超长、流式必需、Key 额度耗尽、上游缺货 vs 欠费、
 *    IP 限制、并发超限、分组/模型受限等 15+ 分支
 */
export function errorDiagnosisKey(
  detail: Pick<
    ErrorRequestDetail,
    "category" | "statusCode" | "message" | "errorBody"
  >,
): string {
  const { category, statusCode } = detail;

  if (
    statusCode === CLIENT_DISCONNECTED_STATUS_CODE ||
    category === "client_cancelled"
  ) {
    return "luchikey.usageErrors.diagnosis.clientCancelled";
  }

  if (category === "transport_error") {
    return "luchikey.usageErrors.diagnosis.upstream";
  }
  if (
    category !== "auth" &&
    category !== "quota" &&
    (looksLikeSupplierLeak(detail.message, category) ||
      looksLikeSupplierLeak(detail.errorBody, category))
  ) {
    return "luchikey.usageErrors.diagnosis.upstream";
  }

  const rawMsg = `${detail.message || ""} ${detail.errorBody || ""}`;
  const msg = rawMsg.toLowerCase();

  if (msg.includes("api_key_expired")) {
    return "luchikey.usageErrors.diagnosis.keyExpired";
  }
  if (statusCode === 401) {
    return "luchikey.usage.errors.hint.401";
  }
  if (
    msg.includes("subscription_expired") ||
    msg.includes("subscription_inactive") ||
    msg.includes("subscription_quota") ||
    msg.includes("subscription_invalid")
  ) {
    return "luchikey.usageErrors.diagnosis.subscription";
  }
  if (
    msg.includes("content_policy_violation") ||
    msg.includes("moderation") ||
    msg.includes("content safety")
  ) {
    return "luchikey.usageErrors.diagnosis.contentPolicy";
  }
  if (
    msg.includes("context_length_exceeded") ||
    msg.includes("maximum context length")
  ) {
    return "luchikey.usageErrors.diagnosis.contextLength";
  }
  if (msg.includes("stream_required")) {
    return "luchikey.usageErrors.diagnosis.streamRequired";
  }
  if (msg.includes("api_key_quota_exhausted")) {
    return "luchikey.usageErrors.diagnosis.keyQuota";
  }
  if (
    statusCode === 400 &&
    (msg.includes("thinking") ||
      msg.includes("reasoning") ||
      msg.includes("effort"))
  ) {
    return "luchikey.usageErrors.diagnosis.thinking";
  }
  if (
    statusCode === 403 &&
    (msg.includes("image generation") || msg.includes("image_gen"))
  ) {
    return "luchikey.usageErrors.diagnosis.imageGen";
  }
  const isUpstreamChannelUnavailable =
    rawMsg.includes("生图渠道暂时不可用") ||
    (/\binsufficient_balance\b/.test(rawMsg) &&
      !/\bINSUFFICIENT_BALANCE\b/.test(rawMsg) &&
      !msg.includes("your balance") &&
      !msg.includes("account balance") &&
      !msg.includes("账户余额"));
  if (isUpstreamChannelUnavailable) {
    return "luchikey.usageErrors.diagnosis.upstreamChannelUnavailable";
  }
  if (
    (statusCode === 402 || statusCode === 403 || statusCode === 429) &&
    (msg.includes("balance") ||
      msg.includes("insufficient") ||
      msg.includes("quota") ||
      category === "quota")
  ) {
    return "luchikey.usageErrors.diagnosis.balance";
  }
  if (
    statusCode === 403 &&
    (IP_RESTRICTION_PATTERN.test(msg) ||
      msg.includes("whitelist") ||
      msg.includes("blacklist"))
  ) {
    return "luchikey.usageErrors.diagnosis.ipRestriction";
  }
  if (msg.includes("concurrency") || msg.includes("concurrent")) {
    return "luchikey.usageErrors.diagnosis.concurrency";
  }
  if (statusCode === 400 && msg.includes("not supported")) {
    return "luchikey.usageErrors.diagnosis.unsupported";
  }
  if (statusCode === 403) {
    return "luchikey.usageErrors.diagnosis.groupRestricted";
  }
  if (statusCode === 404 && isGroupRestrictedError(detail)) {
    return "luchikey.usageErrors.diagnosis.groupModel";
  }
  if (
    statusCode === 404 ||
    (msg.includes("model") &&
      (msg.includes("not found") || msg.includes("unsupported")))
  ) {
    return "luchikey.usageErrors.diagnosis.model";
  }
  if (statusCode === 409) {
    return "luchikey.usageErrors.diagnosis.sessionBound";
  }
  if (statusCode === 429 || category === "rate_limit") {
    return "luchikey.usageErrors.diagnosis.rateLimit";
  }
  if (statusCode >= 500) {
    return "luchikey.usageErrors.diagnosis.upstream";
  }
  const code = String(statusCode);
  if (KNOWN_ERROR_HINT_CODES.has(code)) {
    return `luchikey.usage.errors.hint.${code}`;
  }
  return "luchikey.usageErrors.diagnosis.generic";
}

export type ErrorSelfHealKind =
  | "topUp"
  | "manageKey"
  | "viewPrices"
  | "viewStatus";

export interface ErrorSelfHealSpec {
  kind: ErrorSelfHealKind;
  focusField?: FocusKeyField;
  openEdit?: boolean;
}

/** 按诊断结果与状态码推导一键自救主动作（对齐 UX-05 / P1-9） */
export function errorSelfHealAction(
  detail: Pick<ErrorRequestDetail, "statusCode" | "category">,
  diagnosisKey: string,
): ErrorSelfHealSpec | null {
  if (
    diagnosisKey === "luchikey.usageErrors.diagnosis.balance" ||
    diagnosisKey === "luchikey.usageErrors.diagnosis.subscription"
  ) {
    return { kind: "topUp" };
  }
  if (diagnosisKey === "luchikey.usageErrors.diagnosis.keyExpired") {
    return { kind: "manageKey", openEdit: true, focusField: "expiry" };
  }
  if (diagnosisKey === "luchikey.usageErrors.diagnosis.keyQuota") {
    return { kind: "manageKey", openEdit: true, focusField: "quota" };
  }
  if (diagnosisKey === "luchikey.usageErrors.diagnosis.ipRestriction") {
    return { kind: "manageKey", openEdit: true, focusField: "ip" };
  }
  if (
    diagnosisKey === "luchikey.usageErrors.diagnosis.groupRestricted" ||
    diagnosisKey === "luchikey.usageErrors.diagnosis.groupModel" ||
    diagnosisKey === "luchikey.usageErrors.diagnosis.imageGen" ||
    diagnosisKey === "luchikey.usageErrors.diagnosis.sessionBound"
  ) {
    return { kind: "manageKey", openEdit: true, focusField: "group" };
  }
  if (diagnosisKey === "luchikey.usageErrors.diagnosis.model") {
    return { kind: "viewPrices" };
  }
  if (
    diagnosisKey === "luchikey.usageErrors.diagnosis.rateLimit" ||
    diagnosisKey === "luchikey.usageErrors.diagnosis.concurrency" ||
    detail.statusCode === 401
  ) {
    return { kind: "manageKey" };
  }
  if (
    diagnosisKey === "luchikey.usageErrors.diagnosis.upstream" ||
    diagnosisKey ===
      "luchikey.usageErrors.diagnosis.upstreamChannelUnavailable" ||
    detail.statusCode >= 500 ||
    detail.category === "transport_error"
  ) {
    return { kind: "viewStatus" };
  }
  if (detail.statusCode === 402) {
    return { kind: "topUp" };
  }
  return null;
}

/**
 * 脱敏安全诊断摘要（白名单字段，绝不含 error_body / 凭据 / IP / 请求头；对齐 `usageTroubleshooting.ts`）。
 */
export function buildSafeDiagnosticsSummary(
  detail: Pick<
    ErrorRequestDetail,
    | "id"
    | "requestId"
    | "createdAt"
    | "model"
    | "groupName"
    | "statusCode"
    | "category"
    | "upstreamStatusCode"
  >,
): string {
  const singleLine = (value: string | null | undefined) =>
    (value || "-").replace(/[\r\n\t]/g, " ").slice(0, 256);
  const safeUpstream =
    detail.upstreamStatusCode !== null &&
    detail.upstreamStatusCode !== 401 &&
    detail.upstreamStatusCode !== 402 &&
    detail.upstreamStatusCode !== 403 &&
    detail.upstreamStatusCode < 500
      ? String(detail.upstreamStatusCode)
      : "-";
  return [
    `Error record: ${detail.id}`,
    `Gateway request ID: ${singleLine(detail.requestId)}`,
    `Time: ${singleLine(detail.createdAt)}`,
    `Model: ${singleLine(detail.model)}`,
    `Group: ${singleLine(detail.groupName)}`,
    `HTTP: ${detail.statusCode}`,
    `Category: ${singleLine(detail.category)}`,
    `Upstream HTTP: ${safeUpstream}`,
  ].join("\n");
}

/** 完整诊断文本（含脱敏后消息与响应体，同样经过第三方供应商清洗） */
export function buildFullDiagnostics(
  detail: ErrorRequestDetail,
  displayMessage: string,
  safeErrorBody: string,
): string {
  const lines = [buildSafeDiagnosticsSummary(detail)];
  if (detail.endpoint) lines.push(`Endpoint: ${detail.endpoint}`);
  if (detail.keyName) lines.push(`API Key: ${detail.keyName}`);
  const safePlatform = sanitizeClientVisiblePlatform(detail.platform);
  if (safePlatform) lines.push(`Platform: ${safePlatform}`);
  if (displayMessage) lines.push(`Message: ${displayMessage}`);
  if (safeErrorBody) lines.push(`Body:\n${safeErrorBody}`);
  return lines.join("\n");
}

const RESET_REASON_WHITELIST = new Set([
  "NO_ERROR",
  "PROTOCOL_ERROR",
  "INTERNAL_ERROR",
  "FLOW_CONTROL_ERROR",
  "SETTINGS_TIMEOUT",
  "STREAM_CLOSED",
  "FRAME_SIZE_ERROR",
  "REFUSED_STREAM",
  "CANCEL",
  "COMPRESSION_ERROR",
  "CONNECT_ERROR",
  "ENHANCE_YOUR_CALM",
  "INADEQUATE_SECURITY",
  "HTTP_1_1_REQUIRED",
]);

export function isKnownResetReason(
  reason: string | null | undefined,
): reason is string {
  const trimmed = reason?.trim();
  return Boolean(trimmed && RESET_REASON_WHITELIST.has(trimmed));
}

/** 传输错误时生成脱敏/可读的「对端重置」文案，其余类别原样返回 message */
export function transportMessage(
  t: TFunction,
  detail: {
    category: string;
    message: string;
    resetReason?: string | null;
  },
): string {
  if (detail.category !== "transport_error") return detail.message;
  const reason = detail.resetReason?.trim();
  const protocol =
    reason && RESET_REASON_WHITELIST.has(reason)
      ? `HTTP/2 ${reason}`
      : "HTTP/2";
  return t("luchikey.usageErrors.peerReset", { protocol });
}

/** 按 id 去重，保留第一次出现的（按偏移量分页、翻页之间有新记录时会重复） */
export function uniqueById<T extends { id: number }>(items: readonly T[]): T[] {
  const seen = new Set<number>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

const INTERNAL_UPSTREAM_PLATFORMS = new Set([
  "antigravity",
  "opencode_go",
  "typesafe",
  "command_code",
  "cline",
  "ollama_cloud",
  "vertex",
  "bedrock",
  "gateway",
]);

const SUPPLIER_EXPLICIT_LEAK_RE =
  /(?:no\s+available\s+(?:accounts?|channels?|providers?)|remain_quota|user_quota|预扣费额度失败|账户欠费|账号欠费|无可用账号|无可用渠道|分组无可用渠道|上游渠道|智能路由|固定商家|个人池|sub2api|new-?api|one-?api|openrouter|aihubmix|packycode|dmxapi|zenmux|cubence|88api|typesafe|command_?code|opencode_go|ollama_cloud|antigravity|cc[-_]switch|prism adapter|excel bps|basispoints|https?:\/\/(?!(?:platform\.openai\.com|developers\.openai\.com|cookbook\.openai\.com|help\.openai\.com|docs\.anthropic\.com|docs\.claude\.com|ai\.google\.dev|docs\.x\.ai|api-docs\.deepseek\.com)(?:\/|$|\s)))/i;

const UPSTREAM_BALANCE_LEAK_RE =
  /(?:insufficient\s+(?:account\s+|user\s+|organization\s+|team\s+)?(?:balance|quota|credit)|余额不足|额度已用尽)/i;

export const FALLBACK_UPSTREAM_MSG = "Upstream service temporarily unavailable";

export function looksLikeSupplierLeak(
  text: string,
  category?: string | null,
): boolean {
  if (SUPPLIER_EXPLICIT_LEAK_RE.test(text)) return true;
  if (
    category !== "auth" &&
    category !== "quota" &&
    UPSTREAM_BALANCE_LEAK_RE.test(text)
  ) {
    return true;
  }
  return false;
}

export function sanitizeClientVisibleErrorText(
  raw: string | null | undefined,
  category?: string | null,
): string {
  const text = (raw ?? "").trim();
  if (!text) return "";
  return looksLikeSupplierLeak(text, category) ? FALLBACK_UPSTREAM_MSG : text;
}

export function sanitizeClientVisibleErrorBody(
  raw: string | null | undefined,
  category?: string | null,
): string {
  const text = (raw ?? "").trim();
  if (!text) return "";
  if (looksLikeSupplierLeak(text, category)) {
    return JSON.stringify(
      {
        error: {
          type: "upstream_error",
          message: FALLBACK_UPSTREAM_MSG,
        },
      },
      null,
      2,
    );
  }
  return text;
}

export function sanitizeClientVisiblePlatform(
  platform: string | null | undefined,
): string | null {
  const p = (platform ?? "").trim();
  if (!p) return null;
  if (INTERNAL_UPSTREAM_PLATFORMS.has(p.toLowerCase())) return null;
  return p;
}
