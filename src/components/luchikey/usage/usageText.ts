import type { UsageLog } from "@/lib/api/relayUsage";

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

/** 错误请求状态码的颜色：5xx 红、其余黄 */
export function statusTone(code: number): "exhausted" | "warn" {
  return code >= 500 ? "exhausted" : "warn";
}

/** 状态码对应的「可能的原因」；没有专门说明的 5xx 归一类，其余 null */
export function errorHintKey(code: number): string | null {
  if (code >= 500) return "5xx";
  const known = ["400", "401", "403", "404", "408", "413", "429", "499"];
  return known.includes(String(code)) ? String(code) : null;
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
