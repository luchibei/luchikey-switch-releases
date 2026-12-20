import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isTauri } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  isTicketsDisabled,
  ticketsApi,
  type Ticket,
  type TicketSummary,
} from "@/lib/api/relayTickets";
import { toast } from "@/lib/toast";
import { relayQueryKeys } from "../account/queries";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  isPermanentRelayError,
  TICKET_THREAD_POLL_MS,
  useTicketsEnabled,
} from "../account/supportQueries";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { focusReturnTarget } from "./focusReturn";
import type { TicketPrefill } from "./ticketDraft";
import { TicketsDialog } from "./TicketsDialog";

const MAX_HIDDEN_POLL_BACKOFF_MS = 15 * 60_000;

interface SupportCenter {
  /**
   * 打开「我的工单」。带 `prefill` 时直接进「提交工单」并把标题、内容（和分类）预先填好
   * （从失败的请求、订单过来时用）。
   */
  openTickets: (prefill?: TicketPrefill) => void;
  /** 网关开了工单（没开时各处不显示工单的入口） */
  enabled: boolean;
}

const SupportCenterContext = createContext<SupportCenter | null>(null);

async function focusMainWindow() {
  if (typeof window !== "undefined") {
    window.focus?.();
  }
  if (!isTauri()) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    await win.show().catch(() => {});
    await win.setFocus().catch(() => {});
  } catch {
    // 非窗口环境忽略
  }
}

/**
 * 工单对话框只放一份：钱包页、账号菜单、失败请求的详情、订单都开同一个。
 * 挂在 `RelayAccountProvider` 里面（main.tsx，和 `PaymentCenterProvider` 并排）。
 */
export function SupportCenterProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { signedIn } = useRelayAccount();
  const userId = useRelayAccount().status?.user?.id ?? null;
  const enabled = useTicketsEnabled();
  // 每次打开换一个 session：对话框整个重新挂载，预填的内容不会混进上一次没提交的草稿
  const [state, setState] = useState<{
    open: boolean;
    prefill: TicketPrefill | null;
    ticketId: number | null;
    session: number;
  }>({ open: false, prefill: null, ticketId: null, session: 0 });
  const currentOwner = signedIn ? userId : null;
  const lastOwnerRef = useRef<number | null>(currentOwner);
  const lastUnreadCountRef = useRef<number | null>(null);
  const notifiedKeyRef = useRef<string | null>(null);
  const pendingReplyToastRef = useRef<{
    ticket: Ticket | null;
    unreadCount: number;
  } | null>(null);
  const inFlightRef = useRef(false);
  const [cachedOpenCount, setCachedOpenCount] = useState<number | null>(
    () =>
      queryClient.getQueryData<TicketSummary>(relayQueryKeys.ticketSummary)
        ?.openCount ?? null,
  );
  // 打开工单时焦点在哪儿（钱包页的入口、账号菜单的按钮……）：关掉以后回到那里
  const returnFocus = useRef<HTMLElement | null>(null);

  const openTicketThread = useCallback((ticketId?: number | null) => {
    returnFocus.current = focusReturnTarget(document.activeElement);
    setState((current) => ({
      open: true,
      prefill: null,
      ticketId: ticketId ?? null,
      session: current.session + 1,
    }));
  }, []);

  const value = useMemo<SupportCenter>(
    () => ({
      openTickets: (prefill) => {
        returnFocus.current = focusReturnTarget(document.activeElement);
        setState((current) => ({
          open: true,
          prefill: prefill ?? null,
          ticketId: null,
          session: current.session + 1,
        }));
      },
      enabled,
    }),
    [enabled],
  );
  // 退出、登录失效或切换账号：关掉并清掉上个账号的 prefill/session 与通知计数
  useEffect(() => {
    const prevOwner = lastOwnerRef.current;
    lastOwnerRef.current = currentOwner;
    const switchedAccount = prevOwner !== null && prevOwner !== currentOwner;
    if (!signedIn || switchedAccount) {
      lastUnreadCountRef.current = null;
      notifiedKeyRef.current = null;
      pendingReplyToastRef.current = null;
      setCachedOpenCount(null);
    }
    if (signedIn && !switchedAccount) return;
    setState((current) =>
      current.open || current.prefill !== null || current.ticketId !== null
        ? {
            open: false,
            prefill: null,
            ticketId: null,
            session: current.session + 1,
          }
        : current,
    );
  }, [signedIn, currentOwner]);

  // 被动同步前台已缓存的未读数与活跃工单数基线（不主动发请求），零活跃工单时彻底停用后台轮询
  useEffect(() => {
    if (!signedIn || !enabled) return;
    const syncCached = () => {
      const cached = queryClient.getQueryData<TicketSummary>(
        relayQueryKeys.ticketSummary,
      );
      if (cached) {
        lastUnreadCountRef.current = cached.unreadCount;
        setCachedOpenCount(cached.openCount);
      }
    };
    syncCached();
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.query.queryKey[0] === relayQueryKeys.ticketSummary[0] &&
        event.query.queryKey[1] === relayQueryKeys.ticketSummary[1]
      ) {
        syncCached();
      }
    });
  }, [signedIn, enabled, queryClient]);

  const showReplyToast = useCallback(
    (ticket: Ticket | null, unreadCount: number) => {
      const title = t("luchikey.notices.ticketReplyTitle");
      const body = ticket
        ? ticket.title
        : t("luchikey.notices.ticketReplyBody", { n: unreadCount });
      const openAndFocus = () => {
        void focusMainWindow();
        openTicketThread(ticket?.id ?? null);
      };
      toast.info(title, {
        description: body,
        action: {
          label: t("luchikey.notices.openTicket"),
          onClick: openAndFocus,
        },
      });
    },
    [openTicketThread, t],
  );

  // 窗口处于后台且无系统通知权限时暂存回复提醒，待窗口重新可见时再弹带「查看工单」的应用内通知
  useEffect(() => {
    if (!signedIn || !enabled || typeof document === "undefined") return;
    const flushPendingReplyToast = () => {
      if (document.hidden) return;
      const pending = pendingReplyToastRef.current;
      if (!pending) return;
      pendingReplyToastRef.current = null;
      showReplyToast(pending.ticket, pending.unreadCount);
    };
    document.addEventListener("visibilitychange", flushPendingReplyToast);
    window.addEventListener("focus", flushPendingReplyToast);
    return () => {
      document.removeEventListener("visibilitychange", flushPendingReplyToast);
      window.removeEventListener("focus", flushPendingReplyToast);
    };
  }, [signedIn, enabled, currentOwner, showReplyToast]);

  // 仅当已知有活跃工单（openCount > 0）或尚未建立基线（null，最多探测一次）时允许后台轮询；
  // 明确 openCount === 0 时彻底不挂定时器，避免零工单每日空刷。
  const shouldPollHidden = cachedOpenCount === null || cachedOpenCount > 0;

  // 窗口不在前台时轮询工单未读数：有新客服回复则弹原生系统通知；含并发防重入与错误退避
  useEffect(() => {
    if (!signedIn || !enabled || !shouldPollHidden) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let consecutiveErrors = 0;

    const schedule = (delayMs: number) => {
      if (!active) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void pollHidden();
      }, delayMs);
    };

    const notifyReply = (ticket: Ticket | null, unreadCount: number) => {
      const hasNativePermission =
        typeof window !== "undefined" &&
        "Notification" in window &&
        window.Notification.permission === "granted";
      if (hasNativePermission) {
        const title = t("luchikey.notices.ticketReplyTitle");
        const body = ticket
          ? ticket.title
          : t("luchikey.notices.ticketReplyBody", { n: unreadCount });
        const notif = new window.Notification(title, { body });
        notif.onclick = () => {
          notif.close();
          void focusMainWindow();
          openTicketThread(ticket?.id ?? null);
        };
        return;
      }
      if (typeof document !== "undefined" && document.hidden) {
        pendingReplyToastRef.current = { ticket, unreadCount };
        return;
      }
      showReplyToast(ticket, unreadCount);
    };

    const pollHidden = async () => {
      if (!active) return;
      if (typeof document === "undefined" || !document.hidden) {
        consecutiveErrors = 0;
        schedule(TICKET_THREAD_POLL_MS);
        return;
      }
      const cached = queryClient.getQueryData<TicketSummary>(
        relayQueryKeys.ticketSummary,
      );
      if (cached && cached.openCount <= 0) {
        setCachedOpenCount(0);
        return;
      }
      if (inFlightRef.current) {
        schedule(TICKET_THREAD_POLL_MS);
        return;
      }
      inFlightRef.current = true;
      let summary: TicketSummary;
      try {
        summary = await ticketsApi.summary();
      } catch (error) {
        if (!active) return;
        if (isTicketsDisabled(error) || isPermanentRelayError(error)) {
          return;
        }
        consecutiveErrors += 1;
        const nextDelay =
          isRelayError(error) &&
          (error.status === 429 || error.kind === "rateLimited")
            ? Math.min(
                Math.max(TICKET_THREAD_POLL_MS, (error.retryAfter ?? 60) * 1000),
                MAX_HIDDEN_POLL_BACKOFF_MS,
              )
            : Math.min(
                TICKET_THREAD_POLL_MS * 2 ** consecutiveErrors,
                MAX_HIDDEN_POLL_BACKOFF_MS,
              );
        schedule(nextDelay);
        return;
      } finally {
        inFlightRef.current = false;
      }
      if (!active) return;
      consecutiveErrors = 0;
      const prev = lastUnreadCountRef.current;
      lastUnreadCountRef.current = summary.unreadCount;
      if (prev !== null && summary.unreadCount > prev) {
        let target: Ticket | null = null;
        try {
          const page = await ticketsApi.list("all", 1, 5);
          if (!active) return;
          target =
            page.items.find((item) => item.unread && item.lastFromStaff) ??
            page.items.find((item) => item.unread) ??
            null;
        } catch {
          // 列表失败仍照样发未读提醒
        }
        const key = target
          ? `${target.id}:${target.messageCount}`
          : `unread:${summary.unreadCount}`;
        if (notifiedKeyRef.current !== key) {
          notifiedKeyRef.current = key;
          notifyReply(target, summary.unreadCount);
        }
      }
      setCachedOpenCount(summary.openCount);
      queryClient.setQueryData(relayQueryKeys.ticketSummary, summary);
      if (summary.openCount > 0) {
        schedule(TICKET_THREAD_POLL_MS);
      }
    };

    schedule(TICKET_THREAD_POLL_MS);
    return () => {
      active = false;
      if (timer !== null) clearTimeout(timer);
    };
  }, [
    signedIn,
    enabled,
    shouldPollHidden,
    currentOwner,
    queryClient,
    t,
    openTicketThread,
    showReplyToast,
  ]);

  // 对话框没有 DialogTrigger，Radix 关掉时不知道把焦点还给谁（落到 body，键盘用户得从头 Tab）：
  // 还给打开它的那个元素。它已经不在页面上了（比如是从随后关掉的对话框里打开的）就照默认
  const restoreFocus = useCallback((event: Event) => {
    const target = returnFocus.current;
    returnFocus.current = null;
    if (!target?.isConnected) return;
    event.preventDefault();
    target.focus();
  }, []);
  return (
    <SupportCenterContext.Provider value={value}>
      {children}
      <TicketsDialog
        key={state.session}
        open={state.open && signedIn}
        prefill={state.prefill}
        initialTicketId={state.ticketId}
        onOpenChange={(open) => setState((current) => ({ ...current, open }))}
        onCloseAutoFocus={restoreFocus}
      />
    </SupportCenterContext.Provider>
  );
}

/**
 * 工单的入口。外面没有 `SupportCenterProvider` 时（单独渲染的测试）退回网页控制台的工单页。
 */
export function useSupportCenter(): SupportCenter {
  const center = useContext(SupportCenterContext);
  const openConsole = useOpenRelayConsole();
  const enabled = useTicketsEnabled();
  return (
    center ?? {
      openTickets: () => void openConsole("supportTickets"),
      enabled,
    }
  );
}
