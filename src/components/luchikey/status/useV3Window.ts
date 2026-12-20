import { useEffect, useRef, useState } from "react";
import { isRelayError } from "@/lib/api/relayAccount";
import type { V3StatusData } from "@/lib/api/relayStatus";
import { useV3StatusWindow } from "../account/statusQueries";
import { v3LiveLastSlot, v3PagingEnds } from "./v3Format";

/** 事件记录「在状态条中查看」发来的跳转（seq 变了才算新的请求） */
export interface V3JumpRequest {
  end: number | "latest";
  seq: number;
  componentId?: number;
  componentName?: string;
}

const BACK_TO_LATEST_REASONS = new Set([
  "CHANNEL_MONITOR_MODE_MISMATCH",
  "CHANNEL_MONITOR_DISABLED",
]);

export type V3NavDirection = "older" | "newer";

/** 外部跳转：只处理挂载之后的新请求（换号重挂时不重放旧的） */
function useJump(
  jump: V3JumpRequest | undefined,
  onApply: (end: number | null) => void,
) {
  const applied = useRef(jump?.seq);
  useEffect(() => {
    if (!jump || jump.seq === applied.current) return;
    applied.current = jump.seq;
    onApply(jump.end === "latest" ? null : jump.end);
  }, [jump, onApply]);
}

/**
 * V3 翻页状态：end=null 是最新（用首页共用的 live），否则取该时段。
 * 首次进入历史还没数据时继续画 live（busy 变暗）；网关说 latest 时自动回到最新；
 * 下一次翻页一律按当前显示的 window 算（网关会截到格子边界、夹到 7 天下限）。
 */
export function useV3Window(live: V3StatusData, jump?: V3JumpRequest) {
  const [end, setEnd] = useState<number | null>(null);
  const [pendingDir, setPendingDir] = useState<V3NavDirection | null>(null);
  const win = useV3StatusWindow(end);
  const history = end !== null;
  const winData = history ? win.data : undefined;
  const shown = winData ?? live;
  const fetching = history && win.isFetching;
  const [wasFetching, setWasFetching] = useState(fetching);
  if (wasFetching !== fetching) {
    setWasFetching(fetching);
    if (!fetching && pendingDir !== null) {
      setPendingDir(null);
    }
  }

  useJump(jump, (nextEnd) => {
    setPendingDir(null);
    setEnd(nextEnd);
  });

  useEffect(() => {
    if (end === null || !win.data || win.isPlaceholderData) return;
    if (win.data.window.latest) setEnd(null);
  }, [end, win.data, win.isPlaceholderData]);

  useEffect(() => {
    if (end === null || !isRelayError(win.error)) return;
    if (BACK_TO_LATEST_REASONS.has(win.error.reason ?? "")) setEnd(null);
  }, [end, win.error]);

  const paging = v3PagingEnds(
    shown.window,
    shown.intervalMinutes,
    shown.cellCount,
  );
  const liveLastSlot = v3LiveLastSlot(live.window.end, live.intervalMinutes);

  const goOlder = () => {
    if (!paging) return;
    setPendingDir("older");
    setEnd(paging.older);
  };
  const goNewer = () => {
    if (!paging) return;
    // 已经追上最新时段：直接回到 live，不再多发一次请求
    if (liveLastSlot !== null && paging.newer >= liveLastSlot) {
      setPendingDir(null);
      setEnd(null);
      return;
    }
    setPendingDir("newer");
    setEnd(paging.newer);
  };

  return {
    shown,
    latest: !history,
    canPage: paging !== null,
    fetching,
    fetchingDirection: fetching ? pendingDir : null,
    busy: fetching && (win.isPlaceholderData || !win.data),
    errorNoData: history && win.isError && !win.data,
    errorWithData: history && win.isError && Boolean(win.data),
    error: win.error,
    goOlder,
    goNewer,
    backToLatest: () => {
      setPendingDir(null);
      setEnd(null);
    },
    retry: () => void win.refetch(),
  };
}
