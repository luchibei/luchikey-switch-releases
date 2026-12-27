import { useMemo, useSyncExternalStore } from "react";
import type { LotteryDraw } from "@/lib/api/relayLottery";

/**
 * 还没确认结果的抽奖的幂等键，记在本机（localStorage），发请求之前先写进去：
 * 断网、超时、网关 5xx、应用中途被关掉，下次点「查询上次抽奖结果」只重放已发出但未确认
 * （`sent`）的键，绝不把还没发出的（`unsent`）键一起发出去多扣次数。
 *
 * - 按「账号 id + 奖池 id」分开记：退出后再登录同一个账号还能接着查；换账号看不到别人的。
 * - 逐项记录状态：`unsent`（未发出）→ `sent`（发请求前标记）→ `confirmed`（已拿到结果并缓存）。
 * - 最多 50 条，新的在前；超过 30 天的、格式不对的（被手动改坏）读的时候丢掉。
 * - 兼容旧版 v1 格式（只有 keys 数组）：读出时保守视为全部 `sent`。
 * - localStorage 不可用、写进去读回来不一样时 savePendingDrawBatch 返回 false：这时不发请求。
 */

const STORAGE_KEY = "luchikey-lottery-pending-draws";
const VERSION_V1 = 1;
const VERSION = 2;
const MAX_ENTRIES = 50;
const MAX_AGE_MS = 30 * 24 * 60 * 60_000;
/** 一批几个键（和抽奖次数选择一致） */
const BATCH_SIZES: readonly number[] = [1, 3, 5];
/** Rust 端只收 36 位小写 UUID */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type PendingDrawItemState = "unsent" | "sent" | "confirmed";

export interface PendingDrawItem {
  key: string;
  state: PendingDrawItemState;
  draw?: LotteryDraw;
}

export interface PendingDrawBatch {
  v: typeof VERSION;
  userId: number;
  poolId: number;
  items: readonly PendingDrawItem[];
  savedAt: number;
}

interface LegacyPendingDrawEntry {
  v: typeof VERSION_V1;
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

function isValidItemState(value: unknown): value is PendingDrawItemState {
  return value === "unsent" || value === "sent" || value === "confirmed";
}

function isValidDrawRecord(value: unknown): value is LotteryDraw {
  if (typeof value !== "object" || value === null) return false;
  const draw = value as Partial<LotteryDraw>;
  return (
    typeof draw.id === "number" &&
    typeof draw.poolId === "number" &&
    typeof draw.prize === "object" &&
    draw.prize !== null
  );
}

/** 这一批键合不合格：长度 1/3/5、不重复、都是 UUID */
export function isValidDrawKeys(keys: unknown): keys is readonly string[] {
  if (!Array.isArray(keys) || !BATCH_SIZES.includes(keys.length)) return false;
  if (new Set(keys).size !== keys.length) return false;
  return keys.every((key) => typeof key === "string" && UUID_RE.test(key));
}

function isValidItems(items: unknown): items is readonly PendingDrawItem[] {
  if (!Array.isArray(items) || items.length < 1 || items.length > 5) {
    return false;
  }
  const keys: string[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) return false;
    const candidate = item as Partial<PendingDrawItem>;
    if (typeof candidate.key !== "string" || !UUID_RE.test(candidate.key)) {
      return false;
    }
    if (!isValidItemState(candidate.state)) return false;
    if (candidate.draw !== undefined && !isValidDrawRecord(candidate.draw)) {
      return false;
    }
    keys.push(candidate.key);
  }
  return new Set(keys).size === keys.length;
}

function parseEntry(value: unknown, now: number): PendingDrawBatch | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Partial<
    Omit<PendingDrawBatch, "v"> &
      Omit<LegacyPendingDrawEntry, "v"> & { v: number }
  >;
  if (
    !isPositiveInt(raw.userId) ||
    !isPositiveInt(raw.poolId) ||
    typeof raw.savedAt !== "number" ||
    !Number.isFinite(raw.savedAt) ||
    now - raw.savedAt > MAX_AGE_MS
  ) {
    return null;
  }
  if (raw.v === VERSION && isValidItems(raw.items)) {
    return {
      v: VERSION,
      userId: raw.userId,
      poolId: raw.poolId,
      items: raw.items,
      savedAt: raw.savedAt,
    };
  }
  if (raw.v === VERSION_V1 && isValidDrawKeys(raw.keys)) {
    return {
      v: VERSION,
      userId: raw.userId,
      poolId: raw.poolId,
      items: raw.keys.map((key) => ({ key, state: "sent" })),
      savedAt: raw.savedAt,
    };
  }
  return null;
}

function parseEntries(raw: string | null, now: number): PendingDrawBatch[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: PendingDrawBatch[] = [];
    for (const item of parsed) {
      const entry = parseEntry(item, now);
      if (entry) result.push(entry);
    }
    return result;
  } catch {
    return [];
  }
}

function readAll(now = Date.now()): PendingDrawBatch[] {
  return parseEntries(snapshot(), now);
}

function writeAll(entries: readonly PendingDrawBatch[]): boolean {
  try {
    if (entries.length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}

function sameSlot(entry: PendingDrawBatch, userId: number, poolId: number) {
  return entry.userId === userId && entry.poolId === poolId;
}

/** 这个账号在这个奖池上还没结束的那一批（包含各键状态与已确认结果）；没有时 null */
export function readPendingDrawBatch(
  userId: number,
  poolId: number,
): PendingDrawBatch | null {
  if (!isPositiveInt(userId) || !isPositiveInt(poolId)) return null;
  return readAll().find((entry) => sameSlot(entry, userId, poolId)) ?? null;
}

/** 这个账号在这个奖池上还没确认的那一批键；没有时 null */
export function readPendingDraw(
  userId: number,
  poolId: number,
): readonly string[] | null {
  const batch = readPendingDrawBatch(userId, poolId);
  return batch ? batch.items.map((item) => item.key) : null;
}

/**
 * 发请求之前记下这一批键（初始全部为 `unsent`，同一账号 + 奖池只留一条）。
 * 写进去再读回来比对：抛错（存储满了、不可用）或读回来不一样都返回 false，调用方这时不能发请求。
 */
export function savePendingDrawBatch(
  userId: number,
  poolId: number,
  keys: readonly string[],
  now = Date.now(),
): boolean {
  if (!isPositiveInt(userId) || !isPositiveInt(poolId)) return false;
  if (!isValidDrawKeys(keys)) return false;
  const entry: PendingDrawBatch = {
    v: VERSION,
    userId,
    poolId,
    items: keys.map((key) => ({ key, state: "unsent" })),
    savedAt: now,
  };
  const others = readAll(now).filter((item) => !sameSlot(item, userId, poolId));
  const next = [entry, ...others].slice(0, MAX_ENTRIES);
  if (!writeAll(next)) return false;
  const saved = readPendingDraw(userId, poolId);
  const ok =
    saved !== null &&
    saved.length === keys.length &&
    saved.every((key, index) => key === keys[index]);
  notify();
  return ok;
}

/** 发请求前把该键标为 `sent`：断网/崩掉后只重放 `sent`，绝不重放 `unsent`；写入或回读失败返回 false */
export function markPendingDrawSent(
  userId: number,
  poolId: number,
  key: string,
  now = Date.now(),
): boolean {
  if (!isPositiveInt(userId) || !isPositiveInt(poolId)) return false;
  const all = readAll(now);
  let found = false;
  let changed = false;
  const next = all.map((entry) => {
    if (!sameSlot(entry, userId, poolId)) return entry;
    let entryChanged = false;
    const items = entry.items.map((item) => {
      if (item.key !== key) return item;
      found = true;
      if (item.state !== "unsent") return item;
      changed = true;
      entryChanged = true;
      return { ...item, state: "sent" as const };
    });
    return entryChanged ? { ...entry, items } : entry;
  });
  if (!found) return false;
  if (!changed) return true;
  if (!writeAll(next)) return false;
  const verified = readAll(now).some(
    (entry) =>
      sameSlot(entry, userId, poolId) &&
      entry.items.some((item) => item.key === key && item.state === "sent"),
  );
  if (verified) notify();
  return verified;
}

/** 收到网关结果后把该键标为 `confirmed` 并缓存奖品结果 */
export function markPendingDrawConfirmed(
  userId: number,
  poolId: number,
  key: string,
  draw: LotteryDraw,
  now = Date.now(),
): void {
  if (!isPositiveInt(userId) || !isPositiveInt(poolId)) return;
  const all = readAll(now);
  let changed = false;
  const next = all.map((entry) => {
    if (!sameSlot(entry, userId, poolId)) return entry;
    const items = entry.items.map((item) => {
      if (item.key !== key) return item;
      if (item.state === "confirmed" && item.draw?.id === draw.id) return item;
      changed = true;
      return { key: item.key, state: "confirmed" as const, draw };
    });
    return changed ? { ...entry, items } : entry;
  });
  if (!changed) return;
  if (writeAll(next)) notify();
}

/** 只移除指定键（如重放时网关明确拒绝的 `sent` 键），保留同批 `confirmed` 与 `unsent` 项 */
export function dropPendingDrawKeys(
  userId: number,
  poolId: number,
  keysToRemove: readonly string[],
): void {
  if (keysToRemove.length === 0) return;
  const removeSet = new Set(keysToRemove);
  const all = readAll();
  let changed = false;
  const next: PendingDrawBatch[] = [];
  for (const entry of all) {
    if (!sameSlot(entry, userId, poolId)) {
      next.push(entry);
      continue;
    }
    const remaining = entry.items.filter((item) => !removeSet.has(item.key));
    if (remaining.length !== entry.items.length) changed = true;
    if (remaining.length > 0) {
      next.push({ ...entry, items: remaining });
    }
  }
  if (!changed) return;
  writeAll(next);
  notify();
}

/** 这一批的结果都确认了（显示出来了，或网关明确拒绝了，或用户放弃剩余未抽项）：删掉 */
export function dropPendingDraw(userId: number, poolId: number): void {
  const all = readAll();
  const next = all.filter((entry) => !sameSlot(entry, userId, poolId));
  if (next.length === all.length) return;
  writeAll(next);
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
 * 组件里读某个奖池的待确认批次（写入、更新、删除、别的窗口改动后自动刷新）。
 * userId 不是正整数（还没取到账号）时总是 null。
 */
export function usePendingDrawBatch(
  userId: number | null | undefined,
  poolId: number,
): PendingDrawBatch | null {
  const raw = useSyncExternalStore(subscribePendingDraws, snapshot, snapshot);
  return useMemo(() => {
    if (!isPositiveInt(userId) || !isPositiveInt(poolId)) return null;
    return (
      parseEntries(raw, Date.now()).find((item) =>
        sameSlot(item, userId, poolId),
      ) ?? null
    );
  }, [raw, userId, poolId]);
}

/** 兼容旧调用方：返回整批键数组 */
export function usePendingDrawKeys(
  userId: number | null | undefined,
  poolId: number,
): readonly string[] | null {
  const batch = usePendingDrawBatch(userId, poolId);
  return useMemo(
    () => (batch ? batch.items.map((item) => item.key) : null),
    [batch],
  );
}
