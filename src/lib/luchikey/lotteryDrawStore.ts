import { useMemo, useSyncExternalStore } from "react";

/**
 * 还没确认结果的抽奖的幂等键，记在本机（localStorage），发请求之前先写进去：
 * 断网、超时、网关 5xx、应用中途被关掉，下次点「查询上次抽奖结果」都用原来的键重放，
 * 网关回原来那几次（同一用户、同一键、同一奖池），不会多扣次数。
 *
 * - 按「账号 id + 奖池 id」分开记：退出后再登录同一个账号还能接着查；换账号看不到别人的。
 * - 一批（单抽 / 3 连 / 5 连）的键一起记、一起删：结果显示出来以后才删。
 * - 最多 50 条，新的在前；超过 30 天的、格式不对的（被手动改坏）读的时候丢掉。
 * - localStorage 不可用、写进去读回来不一样时 savePendingDraw 返回 false：这时不发请求。
 */

const STORAGE_KEY = "luchikey-lottery-pending-draws";
const VERSION = 1;
const MAX_ENTRIES = 50;
const MAX_AGE_MS = 30 * 24 * 60 * 60_000;
/** 一批几个键（和抽奖次数选择一致） */
const BATCH_SIZES: readonly number[] = [1, 3, 5];
/** Rust 端只收 36 位小写 UUID */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface PendingDrawEntry {
  v: typeof VERSION;
  userId: number;
  poolId: number;
  keys: readonly string[];
  savedAt: number;
}

type Listener = () => void;
let listeners: readonly Listener[] = [];

function notify(): void {
  listeners.forEach((listener) => listener());
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** 这一批键合不合格：长度 1/3/5、不重复、都是 UUID */
export function isValidDrawKeys(keys: unknown): keys is readonly string[] {
  if (!Array.isArray(keys) || !BATCH_SIZES.includes(keys.length)) return false;
  if (new Set(keys).size !== keys.length) return false;
  return keys.every((key) => typeof key === "string" && UUID_RE.test(key));
}

function isEntry(value: unknown, now: number): value is PendingDrawEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<PendingDrawEntry>;
  return (
    entry.v === VERSION &&
    isPositiveInt(entry.userId) &&
    isPositiveInt(entry.poolId) &&
    typeof entry.savedAt === "number" &&
    Number.isFinite(entry.savedAt) &&
    now - entry.savedAt <= MAX_AGE_MS &&
    isValidDrawKeys(entry.keys)
  );
}

function parseEntries(raw: string | null, now: number): PendingDrawEntry[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is PendingDrawEntry =>
      isEntry(item, now),
    );
  } catch {
    return [];
  }
}

function readAll(now = Date.now()): PendingDrawEntry[] {
  return parseEntries(snapshot(), now);
}

function sameSlot(entry: PendingDrawEntry, userId: number, poolId: number) {
  return entry.userId === userId && entry.poolId === poolId;
}

/** 这个账号在这个奖池上还没确认的那一批键；没有时 null */
export function readPendingDraw(
  userId: number,
  poolId: number,
): readonly string[] | null {
  if (!isPositiveInt(userId) || !isPositiveInt(poolId)) return null;
  return (
    readAll().find((entry) => sameSlot(entry, userId, poolId))?.keys ?? null
  );
}

/**
 * 发请求之前记下这一批键（同一账号 + 奖池只留一条）。写进去再读回来比对：抛错（存储满了、
 * 不可用）或读回来不一样都返回 false，调用方这时不能发请求。
 */
export function savePendingDraw(
  userId: number,
  poolId: number,
  keys: readonly string[],
  now = Date.now(),
): boolean {
  if (!isPositiveInt(userId) || !isPositiveInt(poolId)) return false;
  if (!isValidDrawKeys(keys)) return false;
  const entry: PendingDrawEntry = {
    v: VERSION,
    userId,
    poolId,
    keys: [...keys],
    savedAt: now,
  };
  const others = readAll(now).filter((item) => !sameSlot(item, userId, poolId));
  const next = [entry, ...others].slice(0, MAX_ENTRIES);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    return false;
  }
  const saved = readPendingDraw(userId, poolId);
  const ok =
    saved !== null &&
    saved.length === keys.length &&
    saved.every((key, index) => key === keys[index]);
  notify();
  return ok;
}

/** 这一批的结果都确认了（显示出来了，或网关明确拒绝了）：删掉 */
export function dropPendingDraw(userId: number, poolId: number): void {
  const all = readAll();
  const next = all.filter((entry) => !sameSlot(entry, userId, poolId));
  if (next.length === all.length) return;
  try {
    if (next.length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 删不掉也无害：下次点「查询上次抽奖结果」网关回原来的结果
  }
  notify();
}

/** 订阅变化（本窗口的写入、删除，以及别的窗口改了 localStorage）；返回退订函数 */
export function subscribePendingDraws(listener: Listener): () => void {
  listeners = [...listeners, listener];
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners = listeners.filter((item) => item !== listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** 原样返回存储里的字符串，useSyncExternalStore 靠它判断有没有变化 */
function snapshot(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * 组件里读某个奖池的待确认键（写入、删除、别的窗口改动后自动刷新）。
 * userId 不是正整数（还没取到账号）时总是 null。存储没变时返回同一个数组。
 */
export function usePendingDrawKeys(
  userId: number | null | undefined,
  poolId: number,
): readonly string[] | null {
  const raw = useSyncExternalStore(subscribePendingDraws, snapshot, snapshot);
  return useMemo(() => {
    if (!isPositiveInt(userId) || !isPositiveInt(poolId)) return null;
    const entry = parseEntries(raw, Date.now()).find((item) =>
      sameSlot(item, userId, poolId),
    );
    return entry?.keys ?? null;
  }, [raw, userId, poolId]);
}
