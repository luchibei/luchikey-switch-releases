import { useEffect, useRef, useState } from "react";
import { isRelayError } from "@/lib/api/relayAccount";
import type { V3StatusData } from "@/lib/api/relayStatus";
import { useV3StatusWindow } from "../account/statusQueries";
import { v3LiveLastSlot, v3PagingEnds } from "./v3Format";

/** 事件记录「在状态条中查看」发来的跳转（seq 变了才算新的请求） */
export interface V3JumpRequest {
  end: number | "latest";
  seq: number;
}

const BACK_TO_LATEST_REASONS = new Set([
  "CHANNEL_MONITOR_MODE_MISMATCH",
  "CHANNEL_MONITOR_DISABLED",
]);

/** 外部跳转：只处理挂载之后的新请求（换号重挂时不重放旧的） */
function useJump(
  jump: V3JumpRequest | undefined,
  setEnd: (end: number | null) => void,
) {
  const applied = useRef(jump?.seq);
  useEffect(() => {
    if (!jump || jump.seq === applied.current) return;
    applied.current = jump.seq;
    setEnd(jump.end === "latest" ? null : jump.end);
  }, [jump, setEnd]);
}

/**
 * V3 翻页状态：end=null 是最新（用首页共用的 live），否则取该时段。
 * 首次进入历史还没数据时继续画 live（busy 变暗）；网关说 latest 时自动回到最新；
 * 下一次翻页一律按当前显示的 window 算（网关会截到格子边界、夹到 7 天下限）。
 */
export function useV3Window(live: V3StatusData, jump?: V3JumpRequest) {
  const [end, setEnd] = useState<number | null>(null);
  const win = useV3StatusWindow(end);
  const history = end !== null;
  const winData = history ? win.data : undefined;
  const shown = winData ?? live;
  const fetching = history && win.isFetching;
  useJump(jump, setEnd);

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
    if (paging) setEnd(paging.older);
  };
  const goNewer = () => {
    if (!paging) return;
    // 已经追上最新时段：直接回到 live，不再多发一次请求
    setEnd(
      liveLastSlot !== null && paging.newer >= liveLastSlot
        ? null
        : paging.newer,
    );
  };

  return {
    shown,
    latest: !history,
    canPage: paging !== null,
    fetching,
    busy: fetching && (win.isPlaceholderData || !win.data),
    errorNoData: history && win.isError && !win.data,
    errorWithData: history && win.isError && Boolean(win.data),
    error: win.error,
    goOlder,
    goNewer,
    backToLatest: () => setEnd(null),
    retry: () => void win.refetch(),
  };
}
