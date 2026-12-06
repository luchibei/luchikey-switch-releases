import type { UsageLog } from "@/lib/api/relayUsage";

function validMs(value: number | null | undefined): number | null {
  return value !== null &&
    value !== undefined &&
    Number.isFinite(value) &&
    value >= 0
    ? value
    : null;
}

/** 是否为服务端实测的排队/耗时口径 */
export function isMeasured(log: Pick<UsageLog, "queueTiming">): boolean {
  return log.queueTiming?.measured === true;
}

/** 展示用首字耗时：measured 用 serverFirstTokenMs，否则 firstFrameMs 优先于 firstTokenMs */
export function displayFirstMs(
  log: Pick<UsageLog, "queueTiming" | "firstFrameMs" | "firstTokenMs">,
): number | null {
  if (isMeasured(log)) {
    return validMs(log.queueTiming?.serverFirstTokenMs);
  }
  return validMs(log.firstFrameMs) ?? validMs(log.firstTokenMs);
}

/** 展示用总耗时：measured 用 serverDurationMs，否则 durationMs */
export function displayDurationMs(
  log: Pick<UsageLog, "queueTiming" | "durationMs">,
): number | null {
  if (isMeasured(log)) {
    return validMs(log.queueTiming?.serverDurationMs);
  }
  return validMs(log.durationMs);
}
