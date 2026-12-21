/**
 * Server-calibrated clock utilities for payment order countdowns.
 * Prefers explicit `server_time` fields returned by payment endpoints so
 * client clock skew does not prematurely expire or over-extend payment windows.
 */

let serverOffsetMs = 0;

function parseTimestampMs(raw: unknown): number | null {
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  return null;
}

export function recordServerTime(
  raw: unknown,
  localNowMs: number = Date.now(),
): boolean {
  const serverMs = parseTimestampMs(raw);
  if (serverMs === null || !Number.isFinite(localNowMs)) return false;
  serverOffsetMs = serverMs - localNowMs;
  return true;
}

export function getPaymentClockOffsetMs(): number {
  return serverOffsetMs;
}

export function getCalibratedNowMs(localNowMs: number = Date.now()): number {
  return localNowMs + serverOffsetMs;
}

export function resetPaymentClockOffset(): void {
  serverOffsetMs = 0;
}
