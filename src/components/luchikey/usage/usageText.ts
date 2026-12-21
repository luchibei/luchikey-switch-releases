import type { TFunction } from "i18next";
import type { ErrorRequestDetail, UsageLog } from "@/lib/api/relayUsage";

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

/** 错误请求状态码的颜色：5xx 红、其余黄 */
export function statusTone(code: number): "exhausted" | "warn" {
  return code >= 500 ? "exhausted" : "warn";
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

/** 错误详情的排查建议 i18n key（按内容规则与状态码优先级匹配） */
export function errorDiagnosisKey(
  detail: Pick<
    ErrorRequestDetail,
    "category" | "statusCode" | "message" | "errorBody"
  >,
): string {
  const { category, statusCode } = detail;

  if (category === "transport_error") {
    return "luchikey.usageErrors.diagnosis.upstream";
  }
  if (
    category !== "auth" &&
    (looksLikeSupplierLeak(detail.message, category) ||
      looksLikeSupplierLeak(detail.errorBody, category))
  ) {
    return "luchikey.usageErrors.diagnosis.upstream";
  }

  const msg = `${detail.message} ${detail.errorBody}`.toLowerCase();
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
  if (category !== "auth" && UPSTREAM_BALANCE_LEAK_RE.test(text)) return true;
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
