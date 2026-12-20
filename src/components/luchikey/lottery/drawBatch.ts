import { isRelayError } from "@/lib/api/relayAccount";
import type { LotteryDraw } from "@/lib/api/relayLottery";
import { isSignedOutError } from "@/lib/luchikey/relayErrors";

/** 一次抽几个：单抽 / 3 连 / 5 连（和网页一样） */
export const DRAW_COUNTS = [1, 3, 5] as const;
export type DrawCount = (typeof DRAW_COUNTS)[number];

export function isDrawCount(value: number): value is DrawCount {
  return (DRAW_COUNTS as readonly number[]).includes(value);
}

/**
 * 奖池刷新后次数不够所选的连抽：退到不大于 max(1, 可抽次数) 的最大一档；够就不变。
 */
export function clampDrawCount(
  selected: DrawCount,
  available: number,
): DrawCount {
  if (available >= selected) return selected;
  const limit = Math.max(1, Math.floor(available));
  return [...DRAW_COUNTS].reverse().find((count) => count <= limit) ?? 1;
}

/**
 * 抽奖出错怎么处理键（对齐网页 batch.ts 的 isDefinitiveDrawError）：
 * - keep：结果不明（断网、超时、限流、5xx、408/429、回来的内容解析不了——网关可能已经抽了），
 *   整批键保留，「查询上次抽奖结果」原样重放；
 * - signedOut：登录失效，交给账号模块；首发时丢键，重放时保留（重新登录同一账号还能查）；
 * - definitive：网关明确拒绝了（次数不够、暂停、抽完、奖池下线、键冲突、本地参数错），
 *   剩下的键作废。
 * 认不出的错误按「结果不明」保守处理：多留一批键不会多扣次数。
 */
export type DrawErrorClass = "keep" | "signedOut" | "definitive";

const KEEP_KINDS: ReadonlySet<string> = new Set([
  "network",
  "timeout",
  "rateLimited",
  "server",
  "unexpectedResponse",
]);

export function classifyDrawError(error: unknown): DrawErrorClass {
  if (isSignedOutError(error)) return "signedOut";
  if (!isRelayError(error)) return "keep";
  if (KEEP_KINDS.has(error.kind)) return "keep";
  const status = error.status;
  if (
    status !== undefined &&
    (status >= 500 || status === 408 || status === 429)
  ) {
    return "keep";
  }
  return "definitive";
}

export interface DrawBatchOptions {
  poolId: number;
  keys: readonly string[];
  draw: (poolId: number, key: string) => Promise<LotteryDraw>;
  /** 每发一个请求前问一次：页面已卸载、账号换了就停下（键留在存储里） */
  shouldContinue: () => boolean;
  /** 每发一个请求前调用（把该键标为已发出 `sent`）；返回 false 时终止并拒绝发起请求 */
  onBeforeItem?: (key: string) => boolean | void;
  /** 单个键拿到结果后立即调用（标为 `confirmed` 并缓存奖品） */
  onItemConfirmed?: (key: string, draw: LotteryDraw) => void;
  /** 每确认一个结果调用一次（进度「抽奖中 2/3…」） */
  onProgress?: (done: number) => void;
}

export interface DrawBatchOutcome {
  /** 已确认的结果，按键的顺序 */
  completed: readonly LotteryDraw[];
  total: number;
  /** 停在哪个错误上；全部成功时 null */
  error: unknown;
  errorClass: DrawErrorClass | null;
  /** 半路被叫停（页面卸载、换账号）：键保留，界面不再更新 */
  stopped: boolean;
}

/**
 * 按顺序一个键一个键地抽（不并发：网关按用户加锁，并发也只能排队，还更容易超时）。
 * 遇到错误就停：结果不明时已发出的键保留，重放时已成功的键网关回原结果，未发出的键绝不误发。
 */
export async function runDrawBatch({
  poolId,
  keys,
  draw,
  shouldContinue,
  onBeforeItem,
  onItemConfirmed,
  onProgress,
}: DrawBatchOptions): Promise<DrawBatchOutcome> {
  let completed: readonly LotteryDraw[] = [];
  const total = keys.length;
  for (const key of keys) {
    if (!shouldContinue()) {
      return { completed, total, error: null, errorClass: null, stopped: true };
    }
    if (onBeforeItem?.(key) === false) {
      const error = {
        kind: "local" as const,
        reason: "LOTTERY_SAVE_KEY_FAILED",
        message: "Failed to persist pending draw key state",
      };
      return {
        completed,
        total,
        error,
        errorClass: classifyDrawError(error),
        stopped: false,
      };
    }
    try {
      const drawn = await draw(poolId, key);
      onItemConfirmed?.(key, drawn);
      completed = [...completed, drawn];
      onProgress?.(completed.length);
    } catch (error) {
      return {
        completed,
        total,
        error,
        errorClass: classifyDrawError(error),
        stopped: false,
      };
    }
  }
  return { completed, total, error: null, errorClass: null, stopped: false };
}
