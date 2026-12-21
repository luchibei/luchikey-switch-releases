import { isRelayError } from "@/lib/api/relayAccount";

/**
 * 下单的幂等键：网关按「键 + 请求内容」认一次下单。
 *
 * - 每一次新的下单换一个新键（`crypto.randomUUID()`）；
 * - 只有「同样的内容」在断网、超时、上一次还在处理时重试，才沿用上一次的键：网关要么接着
 *   那一次，要么把那一次的结果原样回来，不会建两单；
 * - 金额、付款方式、券任何一个变了就是另一次下单：沿用旧键网关会回 409 冲突，所以换新键；
 * - 下单成功、或者网关明确拒绝（含 `COUPON_QUOTE_CHANGED` 重新试算后再付）也换新键。
 */
export interface OrderAttempt {
  /** 这次下单的内容（金额、方式、券拼起来） */
  readonly fingerprint: string;
  readonly key: string;
  /** 上一次没有结果（断网、超时、还在处理）：同样的内容重试时可以沿用这个键 */
  readonly retryable: boolean;
}

/** 这些情况下上一次可能已经到了网关：同样的内容重试必须用同一个键 */
const SAME_REQUEST_REASONS = new Set([
  "IDEMPOTENCY_IN_PROGRESS",
  "IDEMPOTENCY_RETRY_BACKOFF",
]);

export function orderFingerprint(parts: {
  amount: number;
  method: string;
  paymentSubtype?: string | null;
  couponId: number | null;
}): string {
  return [
    parts.amount,
    parts.method,
    parts.paymentSubtype ?? "",
    parts.couponId ?? 0,
  ].join("|");
}

/** 这次下单用哪个键：同样的内容、上一次没结果时沿用，其余新生成 */
export function nextAttempt(
  previous: OrderAttempt | null,
  fingerprint: string,
  newKey: () => string,
): OrderAttempt {
  if (previous && previous.retryable && previous.fingerprint === fingerprint) {
    return previous;
  }
  return { fingerprint, key: newKey(), retryable: false };
}

/** 失败了：没有结果的（断网、超时、还在处理）记下可以重试；网关明确拒绝的不沿用 */
export function afterFailure(
  attempt: OrderAttempt,
  error: unknown,
): OrderAttempt {
  return { ...attempt, retryable: isUnsettledError(error) };
}

/** 网关可能已经收到了、只是没回到这里 */
export function isUnsettledError(error: unknown): boolean {
  if (!isRelayError(error)) return false;
  if (error.kind === "network" || error.kind === "timeout") return true;
  if (
    error.kind === "server" &&
    (error.status === 502 || error.status === 503 || error.status === 504)
  ) {
    return true;
  }
  return Boolean(error.reason && SAME_REQUEST_REASONS.has(error.reason));
}
