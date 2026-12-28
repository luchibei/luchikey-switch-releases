import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { isRelayError } from "@/lib/api/relayAccount";
import type { TicketFilter } from "@/lib/api/relayTickets";
import {
  lazyModule,
  relayQueryKeys,
  retryTransient,
  usePublicSettings,
  useRelaySignedIn,
} from "./queries";

const loadNoticesApi = lazyModule(() => import("@/lib/api/relayNotices"));
const loadTicketsApi = lazyModule(() => import("@/lib/api/relayTickets"));
const loadKeyRiskApi = lazyModule(() => import("@/lib/api/relayKeyRisk"));
const loadAffiliateApi = lazyModule(() => import("@/lib/api/relayAffiliate"));
const loadRedeemApi = lazyModule(() => import("@/lib/api/relayRedeem"));

/**
 * 第 3 批的查询：公告、工单、Key 风险提醒、邀请返利、兑换记录。都要登录着才查。
 *
 * 网关给面板接口的限流是每人每分钟共约 240 次（所有面板接口一起算），下面的定时刷新加起来
 * 不到每分钟 1 次；只在窗口在前台时刷新（`refetchIntervalInBackground: false`）。
 */
/** 公告：5 分钟算新鲜，窗口开着时每 10 分钟再看一次 */
const ANNOUNCEMENTS_STALE_MS = 5 * 60_000;
const ANNOUNCEMENTS_POLL_MS = 10 * 60_000;
/** 工单的未读数和未关闭数（控制台也是 60 秒才取一次） */
const TICKET_SUMMARY_STALE_MS = 60_000;
const TICKET_SUMMARY_POLL_MS = 2 * 60_000;
/** 开着的那张工单每 30 秒看一次客服回了没有（和控制台一样） */
export const TICKET_THREAD_POLL_MS = 30_000;
/** Key 风险是后台定时扫出来的，5 分钟看一次足够 */
const KEY_RISK_POLL_MS = 5 * 60_000;
/** 返利额度：打开时顺带把冻结期满的变成可转，所以每次打开都重新取 */
const AFFILIATE_STALE_MS = 30_000;
const REDEEM_STALE_MS = 60_000;

function isTicketsDisabledError(error: unknown): boolean {
  return isRelayError(error) && error.reason === "SUPPORT_TICKET_DISABLED";
}

function isKeyRiskUnavailableError(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.kind === "notFound" || error.status === 404 || error.status === 503)
  );
}

function hasMorePage(last: {
  page: number;
  pageSize: number;
  total: number;
}): boolean {
  return last.page * last.pageSize < last.total;
}

export function isPermanentRelayError(error: unknown): boolean {
  if (!isRelayError(error)) return false;
  return (
    error.status === 403 ||
    error.status === 404 ||
    error.kind === "forbidden" ||
    error.kind === "notFound" ||
    error.kind === "notSignedIn" ||
    error.kind === "sessionExpired" ||
    error.kind === "accountDisabled"
  );
}

export function relayPollInterval(
  baseMs: number,
  isTerminal?: (error: unknown) => boolean,
) {
  return (query: { state: { error: unknown } }): number | false => {
    const error = query.state.error;
    if (isPermanentRelayError(error) || isTerminal?.(error)) {
      return false;
    }
    if (
      isRelayError(error) &&
      (error.status === 429 || error.kind === "rateLimited")
    ) {
      return Math.max(baseMs, (error.retryAfter ?? 60) * 1000);
    }
    return baseMs;
  };
}

export interface PollOptions {
  /**
   * 定时轮询：TanStack Query 每个观察者各自跑 refetchInterval，仅在常驻单点开启 `poll: true`。
   */
  poll?: boolean;
}

export function useAnnouncements({ poll = false }: PollOptions = {}) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.announcements,
    queryFn: async () => (await loadNoticesApi()).noticesApi.list(),
    enabled: signedIn,
    staleTime: ANNOUNCEMENTS_STALE_MS,
    refetchInterval: poll ? relayPollInterval(ANNOUNCEMENTS_POLL_MS) : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: (count, error) =>
      !isPermanentRelayError(error) && retryTransient(count, error),
  });
}

/** 网关开了工单才显示工单的入口 */
export function useTicketsEnabled(): boolean {
  return usePublicSettings().data?.supportTicketsEnabled === true;
}

/** 网关开了邀请返利才显示入口 */
export function useAffiliateEnabled(): boolean {
  return usePublicSettings().data?.affiliateEnabled === true;
}

export interface TicketSummaryOptions {
  /**
   * 定时轮询：TanStack Query 每个观察者各自跑 refetchInterval，只在常驻单点
   * （AccountMenu）开启 `poll: true`，其余入口共享缓存即可。
   */
  poll?: boolean;
}

/** 工单的未读数、未关闭数、上限、分类、提交须知 */
export function useTicketSummary({ poll = false }: TicketSummaryOptions = {}) {
  const signedIn = useRelaySignedIn();
  const ticketsOn = useTicketsEnabled();
  return useQuery({
    queryKey: relayQueryKeys.ticketSummary,
    queryFn: async () => (await loadTicketsApi()).ticketsApi.summary(),
    enabled: signedIn && ticketsOn,
    staleTime: TICKET_SUMMARY_STALE_MS,
    refetchInterval: poll
      ? relayPollInterval(TICKET_SUMMARY_POLL_MS, isTicketsDisabledError)
      : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: (count, error) =>
      !isTicketsDisabledError(error) &&
      !isPermanentRelayError(error) &&
      retryTransient(count, error),
  });
}

/** 工单列表（每页 20 张，「加载更多」）；开着时 2 分钟刷新一次，客服回了能看到红点 */
export function useTickets(filter: TicketFilter, enabled = true) {
  const signedIn = useRelaySignedIn();
  return useInfiniteQuery({
    queryKey: relayQueryKeys.ticketList(filter),
    queryFn: async ({ pageParam }) =>
      (await loadTicketsApi()).ticketsApi.list(filter, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) => (hasMorePage(last) ? last.page + 1 : undefined),
    enabled: signedIn && enabled,
    staleTime: TICKET_SUMMARY_STALE_MS,
    refetchInterval: relayPollInterval(
      TICKET_SUMMARY_POLL_MS,
      isTicketsDisabledError,
    ),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: (count, error) =>
      !isTicketsDisabledError(error) &&
      !isPermanentRelayError(error) &&
      retryTransient(count, error),
  });
}

function isTerminalTicketQueryError(error: unknown): boolean {
  return isTicketsDisabledError(error) || isPermanentRelayError(error);
}

function ticketPollInterval(query: {
  state: { data?: { ticket: { status: string } }; error: unknown };
}): number | false {
  const { data, error } = query.state;
  if (isTerminalTicketQueryError(error)) return false;
  if (
    isRelayError(error) &&
    (error.status === 429 || error.kind === "rateLimited")
  ) {
    return Math.max(TICKET_THREAD_POLL_MS, (error.retryAfter ?? 60) * 1000);
  }
  if (data?.ticket.status === "closed") return false;
  return TICKET_THREAD_POLL_MS;
}

/** 一张工单和它的对话；开着时每 30 秒刷新（关闭、403/404/功能关闭停刷，429 退避） */
export function useTicket(id: number | null) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.ticket(id ?? 0),
    queryFn: async () => (await loadTicketsApi()).ticketsApi.get(id ?? 0),
    enabled: signedIn && id !== null,
    staleTime: 10_000,
    refetchInterval: ticketPollInterval,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: (count, error) =>
      !isTerminalTicketQueryError(error) && retryTransient(count, error),
  });
}

/**
 * Key 风险提醒：一页 50 条，满了接着往后翻，最多 5 页（`readKeyRiskPages`）；网关没有这组接口时
 * error 满足 `isKeyRiskUnavailable`。
 *
 * `readOnly`：只读别处那份查询的结果，自己不取、不定时刷新、切回窗口也不取（Key 卡上的「风险」用：
 * 一张卡一个，不能每张都去取）。其余选项必须和取数据的那份一样：react-query 让同一个查询键的
 * 观察者共用 queryFn、retry 这些选项。
 */
export function useKeyRisks({
  readOnly = false,
  poll = false,
}: { readOnly?: boolean; poll?: boolean } = {}) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.keyRisks,
    queryFn: async () => {
      const { keyRiskApi, readKeyRiskPages } = await loadKeyRiskApi();
      return readKeyRiskPages((before) => keyRiskApi.list(before));
    },
    enabled: signedIn && !readOnly,
    staleTime: KEY_RISK_POLL_MS,
    refetchInterval:
      poll && !readOnly
        ? relayPollInterval(KEY_RISK_POLL_MS, isKeyRiskUnavailableError)
        : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: (count, error) =>
      !isKeyRiskUnavailableError(error) &&
      !isPermanentRelayError(error) &&
      retryTransient(count, error),
  });
}

export function useAffiliate(enabled = true) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.affiliate,
    queryFn: async () => (await loadAffiliateApi()).affiliateApi.detail(),
    enabled: signedIn && enabled,
    staleTime: AFFILIATE_STALE_MS,
    refetchOnWindowFocus: true,
    retry: retryTransient,
  });
}

/** 兑换记录（每页 20 条，「加载更多」） */
export function useRedeemHistory(enabled = true) {
  const signedIn = useRelaySignedIn();
  return useInfiniteQuery({
    queryKey: relayQueryKeys.redeemHistory,
    queryFn: async ({ pageParam }) =>
      (await loadRedeemApi()).redeemHistoryApi.history(pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) => (hasMorePage(last) ? last.page + 1 : undefined),
    enabled: signedIn && enabled,
    staleTime: REDEEM_STALE_MS,
    retry: retryTransient,
  });
}
