import type { UsageLog } from "@/lib/api/relayUsage";

/**
 * 明细行上的输出速度（和网页控制台的 usageOutputTps 一样）：输出 tokens ÷ 整个请求耗时，
 * 含等待时间，不是模型的生成速度。图片、视频、输出不到 2 个 token 或没有耗时的不算。
 */
export function outputTps(
  log: Pick<
    UsageLog,
    | "outputTokens"
    | "durationMs"
    | "imageCount"
    | "imageOutputTokens"
    | "billingMode"
  >,
): number | null {
  const output = log.outputTokens;
  const duration = log.durationMs ?? 0;
  if (!Number.isFinite(output) || !Number.isFinite(duration)) return null;
  if (output < 2 || duration <= 0) return null;
  if (
    log.imageCount > 0 ||
    log.imageOutputTokens > 0 ||
    log.billingMode === "image" ||
    log.billingMode === "video"
  ) {
    return null;
  }
  const tps = output / (duration / 1000);
  return Number.isFinite(tps) ? tps : null;
}

/** 「30.8」；100 及以上取整 */
export function formatTps(tps: number): string {
  return tps >= 100 ? String(Math.round(tps)) : tps.toFixed(1);
}
