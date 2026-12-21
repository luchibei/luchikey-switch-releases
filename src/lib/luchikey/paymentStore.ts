import type { CreatedOrder } from "@/lib/api/relayPayment";

/**
 * 在应用里下的单，付款信息（二维码内容、收款地址、付款页）记在本机：网关之后查订单不会
 * 再给这些，「我的订单」里的「继续支付」全靠它。只在这台电脑上、只记没过期的；
 * USDT 过了付款时间还能补交易哈希，多留 3 小时。localStorage 不可用时就不记（不影响付款）。
 */

const STORAGE_KEY = "luchikey-payment-orders";
const ATTEMPT_STORAGE_KEY = "luchikey-payment-attempts";
/** 最多记几笔（新的挤掉旧的） */
const MAX_ENTRIES = 20;
/** 网关没给到期时间时按 30 分钟算（网关默认的订单有效期） */
const DEFAULT_TTL_MS = 30 * 60_000;
/** USDT 过期后还能补交易哈希的时间 */
const CRYPTO_GRACE_MS = 3 * 60 * 60_000;

export type OrderAttemptScope = "topup" | "subscription";

export interface StoredOrderAttempt {
  userId: number;
  scope: OrderAttemptScope;
  fingerprint: string;
  key: string;
  retryable: boolean;
  savedAt: number;
}

export interface StoredPayment {
  order: CreatedOrder;
  /** 记下的时间（毫秒） */
  savedAt: number;
  /** 下单时的账号 id，避免切号后带给另一个账号 */
  userId?: number;
}

function keepUntil(entry: StoredPayment): number {
  const expires = entry.order.expiresAt
    ? Date.parse(entry.order.expiresAt)
    : Number.NaN;
  const end = Number.isFinite(expires)
    ? expires
    : entry.savedAt + DEFAULT_TTL_MS;
  return entry.order.cryptoAddress ? end + CRYPTO_GRACE_MS : end;
}

function isStoredPayment(value: unknown): value is StoredPayment {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<StoredPayment>;
  return (
    typeof entry.savedAt === "number" &&
    typeof entry.order === "object" &&
    entry.order !== null &&
    typeof entry.order.orderId === "number" &&
    (entry.userId === undefined || typeof entry.userId === "number")
  );
}

function read(): StoredPayment[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isStoredPayment) : [];
  } catch {
    return [];
  }
}

function write(entries: readonly StoredPayment[]): void {
  try {
    if (entries.length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // 存不进去只是没法「继续支付」，付款本身不受影响
  }
}

function live(entries: readonly StoredPayment[], now: number): StoredPayment[] {
  return entries.filter((entry) => keepUntil(entry) > now);
}

/** 记下一笔刚下的单（同一个订单号覆盖旧的） */
export function rememberPayment(
  order: CreatedOrder,
  now = Date.now(),
  userId?: number,
): void {
  const others = live(read(), now).filter(
    (entry) => entry.order.orderId !== order.orderId,
  );
  const next: StoredPayment =
    userId !== undefined
      ? { order, savedAt: now, userId }
      : { order, savedAt: now };
  write([next, ...others].slice(0, MAX_ENTRIES));
}

/** 这一单的付款信息；没记过、已过期或不属于当前账号时 null（顺便清理过期条目） */
export function recallPayment(
  orderId: number,
  now = Date.now(),
  userId?: number,
): CreatedOrder | null {
  const all = read();
  const alive = live(all, now);
  if (alive.length !== all.length) {
    write(alive);
  }
  return (
    alive.find(
      (entry) =>
        entry.order.orderId === orderId &&
        (userId === undefined || entry.userId === userId),
    )?.order ?? null
  );
}

/** 付完、取消了：不再留着 */
export function forgetPayment(orderId: number): void {
  write(read().filter((entry) => entry.order.orderId !== orderId));
}

/** 退出登录或切换账号时清空本机暂存的待支付订单与未决下单意图 */
export function clearStoredPayments(): void {
  write([]);
  try {
    localStorage.removeItem(ATTEMPT_STORAGE_KEY);
  } catch {
    // 无 localStorage 时跳过
  }
}

function isStoredAttempt(value: unknown): value is StoredOrderAttempt {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<StoredOrderAttempt>;
  return (
    typeof entry.userId === "number" &&
    Number.isInteger(entry.userId) &&
    entry.userId > 0 &&
    (entry.scope === "topup" || entry.scope === "subscription") &&
    typeof entry.fingerprint === "string" &&
    entry.fingerprint.length > 0 &&
    typeof entry.key === "string" &&
    entry.key.length > 0 &&
    typeof entry.retryable === "boolean" &&
    typeof entry.savedAt === "number" &&
    Number.isFinite(entry.savedAt)
  );
}

function readAttempts(now: number): StoredOrderAttempt[] {
  try {
    const raw = localStorage.getItem(ATTEMPT_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isStoredAttempt)
      .filter((entry) => now - entry.savedAt <= DEFAULT_TTL_MS);
  } catch {
    return [];
  }
}

function writeAttempts(entries: readonly StoredOrderAttempt[]): void {
  try {
    if (entries.length === 0) localStorage.removeItem(ATTEMPT_STORAGE_KEY);
    else localStorage.setItem(ATTEMPT_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // 存储不可用时仅在内存保留
  }
}

/** 读取跨窗口/重启保留的未决下单意图（按账号 + 场景隔离，超时自动失效） */
export function readOrderAttempt(
  userId: number,
  scope: OrderAttemptScope,
  now = Date.now(),
): StoredOrderAttempt | null {
  if (!Number.isInteger(userId) || userId <= 0) return null;
  const all = readAttempts(now);
  return (
    all.find((entry) => entry.userId === userId && entry.scope === scope) ??
    null
  );
}

/** 持久化未决下单意图：关窗、重启或遇到 502/504/超时后再点提交时沿用同一个幂等键 */
export function saveOrderAttempt(
  attempt: Omit<StoredOrderAttempt, "savedAt">,
  now = Date.now(),
): void {
  if (!Number.isInteger(attempt.userId) || attempt.userId <= 0) return;
  const others = readAttempts(now).filter(
    (entry) =>
      !(entry.userId === attempt.userId && entry.scope === attempt.scope),
  );
  writeAttempts(
    [{ ...attempt, savedAt: now }, ...others].slice(0, MAX_ENTRIES),
  );
}

/** 下单成功或网关明确拒绝后清除未决下单意图 */
export function clearOrderAttempt(
  userId: number,
  scope: OrderAttemptScope,
  now = Date.now(),
): void {
  if (!Number.isInteger(userId) || userId <= 0) return;
  const all = readAttempts(now);
  const next = all.filter(
    (entry) => !(entry.userId === userId && entry.scope === scope),
  );
  if (next.length !== all.length) writeAttempts(next);
}
