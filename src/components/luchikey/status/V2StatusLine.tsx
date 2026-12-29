import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useIsFetching } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { StatusPill } from "@/components/luchikey/kit";
import { HelpTip } from "@/components/ui/help-tip";
import { isRelayError } from "@/lib/api/relayAccount";
import type { V2SnapshotData } from "@/lib/api/relayStatus";
import {
  isWindowVisible,
  subscribeWindowVisibility,
} from "@/lib/windowActivity";
import { relayQueryKeys } from "../account/queries";
import { formatDayClock } from "./statusFormat";
import { nextPollMs } from "./statusRangeQueries";

const TICK_MS = 1000;

/** 每秒走一次的「现在」；不需要倒计时或窗口不可见时停走，恢复时立刻对时 */
function useSecondClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    let timer: number | null = null;
    const stop = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    };
    const start = () => {
      stop();
      timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    };
    const onVisibility = (visible: boolean) => {
      if (!visible) {
        stop();
      } else {
        setNow(Date.now());
        start();
      }
    };
    if (isWindowVisible()) start();
    const unsubscribe = subscribeWindowVisibility(onVisibility);
    return () => {
      stop();
      unsubscribe();
    };
  }, [active]);
  return now;
}

export interface V2StatusLineProps {
  snapshot: {
    data?: V2SnapshotData;
    dataUpdatedAt: number;
    errorUpdatedAt: number;
    error: unknown;
    isPlaceholderData: boolean;
  };
  /** 汇总当前的刷新间隔（回填中更快） */
  intervalMs: number;
  locale: string;
}

/**
 * V2 状态行：左边「数据更新至 MM/DD HH:mm」（当前范围和筛选的汇总）和「部分历史覆盖」，
 * 右边「n 秒后刷新」；取数中换成转圈，被限流时「n 秒后重试」。倒计时只让这一行每秒重绘。
 */
export function V2StatusLine({
  snapshot,
  intervalMs,
  locale,
}: V2StatusLineProps) {
  const { t } = useTranslation();
  const fetching =
    useIsFetching({ queryKey: relayQueryKeys.channelStatus }) > 0;
  const coverage = snapshot.data?.coverage;
  const bootstrapping = Boolean(coverage?.bootstrap?.active);
  const partial = Boolean(
    coverage && !coverage.coverageComplete && !bootstrapping,
  );
  const limited =
    isRelayError(snapshot.error) &&
    (snapshot.error.kind === "rateLimited" || snapshot.error.status === 429);
  const pollMs = nextPollMs(snapshot.error, intervalMs);
  const hasError = Boolean(snapshot.error);
  const baseAt = hasError
    ? snapshot.errorUpdatedAt > 0
      ? snapshot.errorUpdatedAt
      : snapshot.dataUpdatedAt
    : snapshot.dataUpdatedAt;
  const busy = fetching || snapshot.isPlaceholderData;
  const hasCountdown = !busy && pollMs !== false && baseAt > 0;
  const now = useSecondClock(hasCountdown);
  const seconds =
    pollMs !== false && baseAt > 0
      ? Math.max(0, Math.ceil((baseAt + pollMs - now) / 1000))
      : 0;
  if (!coverage && !busy) return null;

  return (
    <div className="lk-num flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12px] text-[var(--lk-ink-3)]">
      <span className="flex flex-wrap items-center gap-2">
        {coverage?.dataThrough && (
          <span>
            {t("luchikey.statusV2.statusLine.dataThrough", {
              time: formatDayClock(coverage.dataThrough, locale),
            })}
          </span>
        )}
        {partial && (
          <>
            <StatusPill tone="warn" size="sm">
              {t("luchikey.statusV2.statusLine.partial")}
            </StatusPill>
            <HelpTip title={t("luchikey.statusV2.statusLine.partial")}>
              {t("luchikey.statusV2.statusLine.partialHint")}
            </HelpTip>
          </>
        )}
      </span>
      <span aria-live="off" className="flex items-center gap-1.5">
        {busy ? (
          <>
            <Loader2
              aria-hidden="true"
              className="lk-icon h-3.5 w-3.5 motion-safe:animate-spin"
            />
            {t("luchikey.statusV2.statusLine.updating")}
          </>
        ) : pollMs === false || baseAt <= 0 ? null : limited || hasError ? (
          t("luchikey.statusV2.statusLine.retryIn", { seconds })
        ) : (
          t("luchikey.statusV2.statusLine.refreshIn", { seconds })
        )}
      </span>
    </div>
  );
}
