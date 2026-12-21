import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { usageLogApi, type UsageTiming } from "@/lib/api/relayUsageLog";
import { formatDuration } from "@/lib/luchikey/usageFormat";
import { useProfile } from "../account/accountQueries";
import { useRelaySignedIn, useRelayStatus } from "../account/queries";

export interface WaterfallSegment {
  key: string;
  label: string;
  startMs: number;
  durationMs: number;
  color: string;
}

const STAGE_COLORS: Record<string, string> = {
  queue: "var(--lk-status-warn-dot)",
  upstream: "var(--lk-status-info-dot)",
  ttft: "var(--lk-badge-purple-fg)",
  stream: "var(--lk-status-ok-dot)",
};

/** 从 `usage.timing` 响应构建有序耗时瀑布段；无有效阶段数据时返回空数组 */
export function buildWaterfallSegments(
  timing: UsageTiming,
  labels: {
    queue: string;
    upstream: string;
    ttft: string;
    stream: string;
  },
): { totalMs: number; segments: WaterfallSegment[] } {
  if (timing.stages.length > 0) {
    let cursor = 0;
    const segments: WaterfallSegment[] = [];
    for (const stage of timing.stages) {
      const dur = stage.durationMs ?? 0;
      if (dur <= 0) continue;
      const start = stage.startMs ?? cursor;
      cursor = Math.max(cursor, start + dur);
      const norm = stage.name.toLowerCase();
      const color =
        norm.includes("queue") ||
        norm.includes("sched") ||
        norm.includes("auth")
          ? STAGE_COLORS.queue
          : norm.includes("stream") || norm.includes("downstream")
            ? STAGE_COLORS.stream
            : norm.includes("ttft") || norm.includes("first")
              ? STAGE_COLORS.ttft
              : STAGE_COLORS.upstream;
      const defaultLabel =
        norm === "queue"
          ? labels.queue
          : norm === "upstream"
            ? labels.upstream
            : norm === "ttft"
              ? labels.ttft
              : norm === "stream"
                ? labels.stream
                : stage.name;
      segments.push({
        key: `${stage.name}-${start}-${segments.length}`,
        label: stage.label || defaultLabel,
        startMs: Math.max(0, start),
        durationMs: dur,
        color,
      });
    }
    const totalMs = Math.max(timing.totalMs ?? 0, cursor);
    return { totalMs, segments };
  }

  const segments: WaterfallSegment[] = [];
  let cursor = 0;

  if (timing.queueMs != null && timing.queueMs > 0) {
    segments.push({
      key: "queue",
      label: labels.queue,
      startMs: 0,
      durationMs: timing.queueMs,
      color: STAGE_COLORS.queue,
    });
    cursor += timing.queueMs;
  }

  if (timing.upstreamWaitMs != null && timing.upstreamWaitMs > 0) {
    segments.push({
      key: "upstream",
      label: labels.upstream,
      startMs: cursor,
      durationMs: timing.upstreamWaitMs,
      color: STAGE_COLORS.upstream,
    });
    cursor += timing.upstreamWaitMs;
  } else if (timing.ttftMs != null && timing.ttftMs > cursor) {
    const ttftDur = timing.ttftMs - cursor;
    segments.push({
      key: "ttft",
      label: labels.ttft,
      startMs: cursor,
      durationMs: ttftDur,
      color: STAGE_COLORS.ttft,
    });
    cursor = timing.ttftMs;
  }

  const streamMs =
    timing.streamMs != null && timing.streamMs > 0
      ? timing.streamMs
      : timing.totalMs != null && timing.totalMs > cursor && segments.length > 0
        ? timing.totalMs - cursor
        : null;

  if (streamMs != null && streamMs > 0) {
    segments.push({
      key: "stream",
      label: labels.stream,
      startMs: cursor,
      durationMs: streamMs,
      color: STAGE_COLORS.stream,
    });
    cursor += streamMs;
  }

  const totalMs = Math.max(timing.totalMs ?? 0, cursor);
  return { totalMs, segments };
}

/**
 * 请求耗时拆解瀑布：按 `GET /usage/:id/timing` 展示排队、上游等待、首字、流式生成等阶段。
 * 旧网关无此接口或返回空数据时优雅隐藏。
 */
export function UsageTimingWaterfall({
  logId,
  fallbackTotalMs,
}: {
  logId: number;
  fallbackTotalMs?: number | null;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const signedIn = useRelaySignedIn();
  const status = useRelayStatus().data;
  const profile = useProfile();
  // 线上 `GET /usage/:id/timing` 仅对 `observer` 角色开放，普通用户与管理员调用必返 403
  const statusRole = (status?.user as { role?: string } | null | undefined)
    ?.role;
  const isObserver =
    statusRole === "observer" || profile.data?.role === "observer";

  const timingQuery = useQuery({
    queryKey: ["luchikey-relay", "usage-timing", logId],
    queryFn: () => usageLogApi.timing(logId),
    enabled: signedIn && isObserver && logId > 0,
    staleTime: 60_000,
    retry: false,
  });

  const waterfall = useMemo(() => {
    if (!timingQuery.data) return null;
    const built = buildWaterfallSegments(timingQuery.data, {
      queue: t("luchikey.usageDetail.timing.stageQueue"),
      upstream: t("luchikey.usageDetail.timing.stageUpstream"),
      ttft: t("luchikey.usageDetail.timing.stageTtft"),
      stream: t("luchikey.usageDetail.timing.stageStream"),
    });
    if (built.segments.length === 0) return null;
    const totalMs = Math.max(built.totalMs, fallbackTotalMs ?? 0);
    if (totalMs <= 0) return null;
    return { totalMs, segments: built.segments };
  }, [timingQuery.data, fallbackTotalMs, t]);

  if (!waterfall) return null;

  return (
    <div
      data-testid="lk-usage-timing-waterfall"
      className="mt-1.5 flex flex-col gap-1.5 rounded-xl bg-[var(--lk-fill)] px-2.5 py-2"
    >
      <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-[var(--lk-ink-2)]">
        <span>{t("luchikey.usageDetail.timing.waterfallTitle")}</span>
        <span className="lk-num text-[var(--lk-ink-3)]">
          {formatDuration(waterfall.totalMs, locale)}
        </span>
      </div>
      <div className="flex flex-col gap-1">
        {waterfall.segments.map((seg) => {
          const leftPct = Math.min(
            98,
            Math.max(0, (seg.startMs / waterfall.totalMs) * 100),
          );
          const widthPct = Math.min(
            100 - leftPct,
            Math.max(2, (seg.durationMs / waterfall.totalMs) * 100),
          );
          return (
            <div key={seg.key} className="flex flex-col gap-0.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate text-[var(--lk-ink-2)]">
                  {seg.label}
                </span>
                <span className="lk-num shrink-0 text-[var(--lk-ink-3)]">
                  {formatDuration(seg.durationMs, locale)}
                </span>
              </div>
              <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--lk-line)]">
                <span
                  aria-hidden="true"
                  className="absolute top-0 h-full rounded-full"
                  style={{
                    left: `${leftPct}%`,
                    width: `${widthPct}%`,
                    backgroundColor: seg.color,
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
