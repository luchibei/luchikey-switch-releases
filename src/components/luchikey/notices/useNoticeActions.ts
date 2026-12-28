import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { Announcement } from "@/lib/api/relayNotices";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { lazyModule, relayQueryKeys } from "../account/queries";
import { withReadAt } from "./noticeModel";

const loadNoticesApi = lazyModule(() => import("@/lib/api/relayNotices"));

export interface NoticeActions {
  /** 标一条已读：先在界面上改掉，没标上时改回来并提示。返回标上了没有 */
  markRead: (id: number) => Promise<boolean>;
  /** 全部已读（同时最多 4 条）：先在界面上全改掉，没标上的改回来并提示 */
  markAllRead: (ids: readonly number[]) => Promise<void>;
}

/** 标已读（公告列表、详情、弹窗共用）：直接改缓存里的已读时间，铃铛上的数字跟着变 */
export function useNoticeActions(): NoticeActions {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();

  /** 发请求前先在界面上改成已读 */
  const patchReadAt = useCallback(
    async (ids: readonly number[], readAt: string) => {
      // 正在取的列表（发请求前的样子）回来会把刚改的盖掉：先停掉
      await queryClient.cancelQueries({
        queryKey: relayQueryKeys.announcements,
      });
      queryClient.setQueryData<Announcement[]>(
        relayQueryKeys.announcements,
        (current) => (current ? withReadAt(current, ids, readAt) : current),
      );
    },
    [queryClient],
  );

  /**
   * 请求结束后按结果再改一次：标上了的已读，没标上的改回未读。标的这段时间里列表可能刷新过
   * （点了刷新、定时刷新，网关那时还没记下的又成了未读）。这时还在取的列表也可能是网关记下之前
   * 发出的，回来又会把标上了的盖成未读：重新取一次。
   */
  const settleReadAt = useCallback(
    (read: readonly number[], unread: readonly number[], readAt: string) => {
      const queryKey = relayQueryKeys.announcements;
      queryClient.setQueryData<Announcement[]>(queryKey, (current) =>
        current
          ? withReadAt(withReadAt(current, read, readAt), unread, null)
          : current,
      );
      if (read.length > 0 && queryClient.isFetching({ queryKey }) > 0) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
    [queryClient],
  );

  const markRead = useCallback(
    async (id: number) => {
      const target = captureProfileTarget(queryClient);
      const readAt = new Date().toISOString();
      await patchReadAt([id], readAt);
      try {
        const { noticesApi } = await loadNoticesApi();
        await noticesApi.markRead(id);
      } catch (error) {
        if (!isSameSessionTarget(queryClient, target)) return false;
        settleReadAt([], [id], readAt);
        toast.error(
          t("luchikey.notices.markFailed", {
            error: relayErrorMessage(t, error),
          }),
        );
        // 登录失效时回到未登录状态（和别处一样）
        reportError(error);
        return false;
      }
      if (!isSameSessionTarget(queryClient, target)) return false;
      settleReadAt([id], [], readAt);
      return true;
    },
    [queryClient, patchReadAt, settleReadAt, reportError, t],
  );

  const markAll = useCallback(
    async (ids: readonly number[]) => {
      if (ids.length === 0) return;
      const target = captureProfileTarget(queryClient);
      const readAt = new Date().toISOString();
      await patchReadAt(ids, readAt);
      // 明确传入 noticesApi.markRead：测试替换的是导出的 noticesApi
      const { markAllRead, noticesApi } = await loadNoticesApi();
      const { failed, error } = await markAllRead(
        ids,
        noticesApi.markRead,
        () => !isSameSessionTarget(queryClient, target),
      );
      if (!isSameSessionTarget(queryClient, target)) return;
      const missed = new Set(failed);
      settleReadAt(
        ids.filter((id) => !missed.has(id)),
        failed,
        readAt,
      );
      if (failed.length === 0) {
        toast.success(t("luchikey.notices.allMarked"));
        return;
      }
      toast.error(
        t("luchikey.notices.markAllFailed", {
          n: failed.length,
          error: relayErrorMessage(t, error),
        }),
      );
      reportError(error);
    },
    [queryClient, patchReadAt, settleReadAt, reportError, t],
  );

  return useMemo(
    () => ({ markRead, markAllRead: markAll }),
    [markRead, markAll],
  );
}
