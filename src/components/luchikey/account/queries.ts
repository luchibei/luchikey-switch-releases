import { useEffect } from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  isRelayError,
  relayAccountApi,
  type RelayAccountStatus,
} from "@/lib/api/relayAccount";
import { isTransientError } from "@/lib/luchikey/relayErrors";

/** 复用同一个动态模块加载 Promise：避免并发首载重复解析，也避免测试中异步 `vi.mock(importOriginal)` 并发竞态。 */
export function lazyModule<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (!pending) {
      pending = load().catch((error) => {
        pending = null;
        throw error;
      });
    }
    return pending;
  };
}

const loadCheckinApi = lazyModule(() => import("@/lib/api/relayCheckin"));
const loadUsageApi = lazyModule(() => import("@/lib/api/relayUsage"));

/**
 * LuchiKey 账号数据的查询（react-query）。都以 `luchikey-relay` 开头：退出登录时整组清掉，
 * 登录失效时由 `RelayAccountProvider` 统一处理。
 */
export const relayQueryKeys = {
  all: ["luchikey-relay"] as const,
  status: ["luchikey-relay", "status"] as const,
  agreement: ["luchikey-relay", "agreement"] as const,
  dashboard: ["luchikey-relay", "dashboard"] as const,
  homeRecentUsageAll: ["luchikey-relay", "home-recent-usage"] as const,
  homeRecentUsage: (query: object) =>
    ["luchikey-relay", "home-recent-usage", query] as const,
  usageTrend: ["luchikey-relay", "usage-trend"] as const,
  checkin: ["luchikey-relay", "checkin"] as const,
  keyDetail: (id: number) => ["luchikey-relay", "key-detail", id] as const,
  qr: (text: string) => ["luchikey-relay", "qr", text] as const,
  paymentCheckout: ["luchikey-relay", "payment-checkout"] as const,
  paymentConfig: ["luchikey-relay", "payment-config"] as const,
  paymentOrder: (id: number) =>
    ["luchikey-relay", "payment-order", id] as const,
  paymentOrders: (status: string) =>
    ["luchikey-relay", "payment-orders", status] as const,
  refundProviders: ["luchikey-relay", "refund-providers"] as const,
  keys: ["luchikey-relay", "keys"] as const,
  groups: ["luchikey-relay", "groups"] as const,
  usage: (ids: readonly number[]) =>
    [
      "luchikey-relay",
      "usage",
      [...ids].sort((a, b) => a - b).join(","),
    ] as const,
  /** 用量页这一组（刷新时整组作废） */
  accountUsage: ["luchikey-relay", "account-usage"] as const,
  usageStats: (query: object) =>
    ["luchikey-relay", "account-usage", "stats", query] as const,
  usageSnapshot: (query: object, granularity: string) =>
    [
      "luchikey-relay",
      "account-usage",
      "snapshot",
      query,
      granularity,
    ] as const,
  usageLogs: (query: object) =>
    ["luchikey-relay", "account-usage", "logs", query] as const,
  usageErrors: (query: object) =>
    ["luchikey-relay", "account-usage", "errors", query] as const,
  usageErrorDetail: (id: number) =>
    ["luchikey-relay", "account-usage", "error", id] as const,
  keyDaily: (id: number) => ["luchikey-relay", "key-daily", id] as const,
  publicSettings: ["luchikey-relay", "public-settings"] as const,
  // 第 3 批：公告、工单、Key 风险、邀请返利、兑换记录
  announcements: ["luchikey-relay", "announcements"] as const,
  /** 工单这一组（建、回、关、开之后整组刷新） */
  tickets: ["luchikey-relay", "tickets"] as const,
  ticketSummary: ["luchikey-relay", "tickets", "summary"] as const,
  ticketList: (filter: string) =>
    ["luchikey-relay", "tickets", "list", filter] as const,
  ticket: (id: number) => ["luchikey-relay", "tickets", "detail", id] as const,
  keyRisks: ["luchikey-relay", "key-risks"] as const,
  affiliate: ["luchikey-relay", "affiliate"] as const,
  redeemHistory: ["luchikey-relay", "redeem-history"] as const,
  lottery: ["luchikey-relay", "lottery"] as const,
  // 第 4 批：账号与安全（两步验证的密钥、恢复码不进缓存，只有状态）
  profile: ["luchikey-relay", "profile"] as const,
  totpStatus: ["luchikey-relay", "totp-status"] as const,
  passkeys: ["luchikey-relay", "passkeys"] as const,
  /** 安全记录这一组（刷新时整组作废） */
  security: ["luchikey-relay", "security"] as const,
  securitySummary: ["luchikey-relay", "security", "summary"] as const,
  securityEvents: (page: number) =>
    ["luchikey-relay", "security", "events", page] as const,
  securityEvent: (id: number) =>
    ["luchikey-relay", "security", "event", id] as const,
  qqBinding: ["luchikey-relay", "qq-binding"] as const,
  // 第 5 批：模型价格、服务状态、订阅、平台限额、Key 并发、MCP
  pricing: ["luchikey-relay", "pricing"] as const,
  pricingPlaza: ["luchikey-relay", "pricing", "plaza"] as const,
  groupRates: ["luchikey-relay", "groups", "rates"] as const,
  statusV2Matrix: (params: Record<string, string>) =>
    ["luchikey-relay", "channel-status", "v2-matrix", params] as const,
  statusV2Snapshot: (params: Record<string, string>) =>
    ["luchikey-relay", "channel-status", "v2-snapshot", params] as const,
  /** V2 筛选项目录（只按范围取，不受筛选影响） */
  statusV2Dimensions: (range: string) =>
    ["luchikey-relay", "channel-status", "v2-dimensions", range] as const,
  statusV2Models: (params: Record<string, string>) =>
    ["luchikey-relay", "channel-status", "v2-models", params] as const,
  statusV2Errors: (params: Record<string, string>) =>
    ["luchikey-relay", "channel-status", "v2-errors", params] as const,
  statusV2Users: (params: Record<string, string>) =>
    ["luchikey-relay", "channel-status", "v2-users", params] as const,
  channelStatus: ["luchikey-relay", "channel-status"] as const,
  statusV3: ["luchikey-relay", "channel-status", "v3"] as const,
  /** V3 历史时段（end 为 unix 秒；在 channelStatus 前缀下，刷新和换号会一起清） */
  statusV3Window: (end: number) =>
    ["luchikey-relay", "channel-status", "v3-window", end] as const,
  statusV3Incidents: (page: number) =>
    ["luchikey-relay", "channel-status", "v3-incidents", page] as const,
  statusV1List: ["luchikey-relay", "channel-status", "v1-list"] as const,
  statusV1Detail: (id: number) =>
    ["luchikey-relay", "channel-status", "v1-detail", id] as const,
  pelicanList: ["luchikey-relay", "pelican-list"] as const,
  /** 一个鹈鹕测智作品的正文（处理后的静态文档；作品快照不会变） */
  pelicanItem: (id: number) => ["luchikey-relay", "pelican-item", id] as const,
  subscriptions: ["luchikey-relay", "subscriptions"] as const,
  platformQuotas: ["luchikey-relay", "platform-quotas"] as const,
  keysConcurrency: (ids: readonly number[]) =>
    [
      "luchikey-relay",
      "keys-concurrency",
      [...ids].sort((a, b) => a - b).join(","),
    ] as const,
  mcpConfig: ["luchikey-relay", "mcp", "config"] as const,
  mcpGrants: ["luchikey-relay", "mcp", "grants"] as const,
  mcpToolVersions: ["luchikey-relay", "mcp-tool-versions"] as const,
};

/** 不携带用户令牌的公开查询（`Access::Public`）：其 401 不代表当前登录会话失效 */
export function isPublicRelayQueryKey(queryKey: readonly unknown[]): boolean {
  const [scope, name, sub] = queryKey;
  if (scope !== relayQueryKeys.all[0]) return false;
  if (
    name === "public-settings" ||
    name === "agreement" ||
    name === "captcha"
  ) {
    return true;
  }
  if (name === "pricing" && sub === "plaza") return true;
  if (name === "usage" && sub === "display-settings") return true;
  return false;
}

/** 后端在系统凭据库/索引瞬时锁定或 IO 忙时返回的原因码，前端自动退避重试而不误踢回登录页 */
export const CREDENTIAL_STORE_TRANSIENT_REASON = "credential_store_transient";

export function isCredentialStoreTransientError(error: unknown): boolean {
  return (
    isRelayError(error) && error.reason === CREDENTIAL_STORE_TRANSIENT_REASON
  );
}

const CREDENTIAL_STORE_MAX_RETRIES = 4;

export function retryRelayStatus(
  failureCount: number,
  error: unknown,
): boolean {
  return (
    failureCount < CREDENTIAL_STORE_MAX_RETRIES &&
    isCredentialStoreTransientError(error)
  );
}

export function relayStatusRetryDelay(attemptIndex: number): number {
  return Math.min(1000 * 2 ** attemptIndex, 10_000);
}

/** 断网、5xx 或凭据库瞬时锁定这类暂时的错误自动重试；限流不重试（越试越久） */
export function retryTransient(failureCount: number, error: unknown): boolean {
  if (isRelayError(error) && error.kind === "rateLimited") return false;
  if (isCredentialStoreTransientError(error)) {
    return failureCount < 2;
  }
  return failureCount < 1 && isTransientError(error);
}

/**
 * 公开只读查询（协议、公开设置）在 Rust 侧已对所有镜像域做 hedged read（约 25s 超时），
 * 超时错误不再二次重试，避免双倍超时卡住登录页；其余非超时瞬时错误或凭据库瞬时锁定仍按 `retryTransient` 重试。
 */
export function retryPublicNonTimeout(
  failureCount: number,
  error: unknown,
): boolean {
  if (isRelayError(error) && error.kind === "timeout") return false;
  return retryTransient(failureCount, error);
}

const LOGIN_PREREQUISITE_QUERY_NAMES: ReadonlySet<string> = new Set([
  "agreement",
  "public-settings",
  "captcha",
]);

export function isLoginPrerequisiteQueryKey(
  queryKey: readonly unknown[],
): boolean {
  return (
    queryKey[0] === relayQueryKeys.all[0] &&
    LOGIN_PREREQUISITE_QUERY_NAMES.has(String(queryKey[1]))
  );
}

/**
 * 镜像域切换后恢复查询：
 * - 登录前置公开查询（协议、公开设置、验证码）即使仍在 `fetching`（卡在旧镜像上）或已 `error`，也先取消再重拉；
 * - 其余查询仅补刷已 `error` 且未在请求中的查询。
 */
export function recoverQueriesOnMirrorSwitch(queryClient: QueryClient): void {
  const prereqQueries = queryClient.getQueryCache().findAll({
    queryKey: relayQueryKeys.all,
    predicate: (query) =>
      isLoginPrerequisiteQueryKey(query.queryKey) &&
      (query.state.fetchStatus === "fetching" ||
        (query.isActive() && query.state.status === "error")),
  });

  if (prereqQueries.length > 0) {
    const prereqHashes = new Set(prereqQueries.map((query) => query.queryHash));
    const matchPrereq = (query: { queryHash: string }) =>
      prereqHashes.has(query.queryHash);
    // 不能 await cancelQueries：Tauri invoke 忽略 AbortSignal，旧镜像挂起时 cancelQueries 会等到旧 Promise 结束。
    // 也不能依赖 refetchQueries 的默认过滤：无观察者且尚未完成过的 fetchQuery 会被 query.isDisabled() 跳过。
    // 同步触发 cancelQueries（将 fetchStatus 重置为 idle）后，立刻对命中查询调用 query.fetch 重拉。
    void queryClient.cancelQueries({
      queryKey: relayQueryKeys.all,
      predicate: matchPrereq,
    });
    for (const query of prereqQueries) {
      if (query.isStatic()) continue;
      void query.fetch(undefined, { cancelRefetch: true }).catch(() => {
        // 失败状态已写入 query cache，由对应 UI 显示重试入口
      });
    }
  }

  void queryClient.refetchQueries({
    queryKey: relayQueryKeys.all,
    predicate: (query) =>
      !isLoginPrerequisiteQueryKey(query.queryKey) &&
      query.state.status === "error" &&
      query.state.fetchStatus !== "fetching",
  });
}

/** 余额等首页数据多久算新鲜 */
const DASHBOARD_STALE_MS = 30_000;
/** 窗口一直开着时多久自己刷新一次余额和今日花费（窗口看不见时不刷新） */
const DASHBOARD_REFRESH_MS = 2 * 60_000;
const KEYS_STALE_MS = 30_000;
const GROUPS_STALE_MS = 10 * 60_000;
/** 签到状态一天才变一次（签到时直接用回应更新） */
const CHECKIN_STALE_MS = 5 * 60_000;

/**
 * 与 `supportQueries.relayPollInterval` 等价的轮询退避函数（放在 `queries.ts` 避免循环依赖与
 * 跨模块拉入工单/公告等 API）：遇到永久错误/鉴权失效立即停止，429 遵循 `retryAfter`。
 */
export function relayPollInterval(
  baseMs: number,
  isTerminal?: (error: unknown) => boolean,
) {
  return (query: { state: { error: unknown } }): number | false => {
    const error = query.state.error;
    if (isRelayError(error)) {
      if (
        error.status === 403 ||
        error.status === 404 ||
        error.kind === "forbidden" ||
        error.kind === "notFound" ||
        error.kind === "notSignedIn" ||
        error.kind === "sessionExpired" ||
        error.kind === "accountDisabled"
      ) {
        return false;
      }
      if (isTerminal?.(error)) {
        return false;
      }
      if (error.status === 429 || error.kind === "rateLimited") {
        const retryAfter = error.retryAfter;
        const retryMs =
          typeof retryAfter === "number" &&
          Number.isFinite(retryAfter) &&
          retryAfter > 0
            ? retryAfter * 1000
            : 60_000;
        return Math.max(baseMs, retryMs);
      }
    } else if (isTerminal?.(error)) {
      return false;
    }
    return baseMs;
  };
}
const dashboardRefreshInterval = relayPollInterval(DASHBOARD_REFRESH_MS);

export function useRelayStatus(enabled = true) {
  return useQuery({
    queryKey: relayQueryKeys.status,
    queryFn: () => relayAccountApi.status(),
    enabled,
    staleTime: Infinity,
    retry: retryRelayStatus,
    retryDelay: relayStatusRetryDelay,
  });
}

const selectRelaySignedIn = (status: RelayAccountStatus): boolean =>
  status.signedIn === true;

export function useRelaySignedIn(): boolean {
  return (
    useQuery({
      queryKey: relayQueryKeys.status,
      queryFn: () => relayAccountApi.status(),
      staleTime: Infinity,
      retry: retryRelayStatus,
      retryDelay: relayStatusRetryDelay,
      select: selectRelaySignedIn,
    }).data === true
  );
}

export interface PollOptions {
  /**
   * 定时轮询：TanStack Query 每个观察者各自跑 refetchInterval，仅在常驻单点开启 `poll: true`，
   * 其余组件共享同一份查询缓存，避免页面挂出多份错峰定时器。
   */
  poll?: boolean;
}

export function useRelayDashboard({ poll = false }: PollOptions = {}) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.dashboard,
    queryFn: () => relayAccountApi.dashboard(),
    enabled: signedIn,
    staleTime: DASHBOARD_STALE_MS,
    refetchInterval: poll ? dashboardRefreshInterval : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: retryTransient,
    placeholderData: keepPreviousData,
  });
}

/** 近 7 天花费图的数据：和余额一样多久算新鲜，「今天」那根柱子才跟得上「今日花费」 */
export function useRelayUsageTrend({ poll = false }: PollOptions = {}) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.usageTrend,
    queryFn: () => relayAccountApi.usageTrend(),
    enabled: signedIn,
    staleTime: DASHBOARD_STALE_MS,
    refetchInterval: poll ? dashboardRefreshInterval : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: retryTransient,
    placeholderData: keepPreviousData,
  });
}

export function useRelayKeys(enabled = true) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.keys,
    queryFn: () => relayAccountApi.keys(),
    enabled: enabled && signedIn,
    staleTime: KEYS_STALE_MS,
    retry: retryTransient,
    placeholderData: keepPreviousData,
  });
}

export function useRelayGroups(enabled = true) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.groups,
    queryFn: () => relayAccountApi.groups(),
    enabled: enabled && signedIn,
    staleTime: GROUPS_STALE_MS,
    retry: retryTransient,
  });
}

export function useRelayKeysUsage(ids: readonly number[]) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.usage(ids),
    queryFn: () => relayAccountApi.keysUsage([...ids]),
    enabled: signedIn && ids.length > 0,
    staleTime: DASHBOARD_STALE_MS,
    retry: retryTransient,
    placeholderData: keepPreviousData,
  });
}

const SHANGHAI_DAY_MS = 24 * 60 * 60 * 1000;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

function msUntilNextBeijingMidnightBuffer(nowMs = Date.now()): number {
  const shifted = nowMs + SHANGHAI_OFFSET_MS;
  const msInDay =
    ((shifted % SHANGHAI_DAY_MS) + SHANGHAI_DAY_MS) % SHANGHAI_DAY_MS;
  return Math.max(1000, SHANGHAI_DAY_MS - msInDay + 5000);
}

/** 每日签到：今天签了没有、本月累计几天、本周记录（快捷操作上的「今日已签」也看它） */
export function useCheckinStatus() {
  const signedIn = useRelaySignedIn();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!signedIn) return;
    let timer: number | null = null;
    const schedule = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        if (typeof document === "undefined" || !document.hidden) {
          void queryClient.invalidateQueries({
            queryKey: relayQueryKeys.checkin,
          });
        }
        schedule();
      }, msUntilNextBeijingMidnightBuffer());
    };
    schedule();
    return () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
  }, [queryClient, signedIn]);
  return useQuery({
    queryKey: relayQueryKeys.checkin,
    queryFn: async () => (await loadCheckinApi()).checkinApi.status(),
    enabled: signedIn,
    staleTime: CHECKIN_STALE_MS,
    refetchOnWindowFocus: true,
    retry: retryTransient,
  });
}

/** 网关公开设置多久算新鲜（功能开关很少变） */
const SETTINGS_STALE_MS = 10 * 60_000;

/** 网关的公开设置：错误请求、工单、邀请返利开没开（没取到时都当没开） */
export function usePublicSettings(enabled = true) {
  const signedIn = useRelaySignedIn();
  return useGatewaySettings(enabled && signedIn);
}

/**
 * 同一份公开设置，不用登录也能查（登录页上的注册、找回密码要看开没开）。
 * 和 {@link usePublicSettings} 共用缓存。
 */
export function useGatewaySettings(enabled = true) {
  return useQuery({
    queryKey: relayQueryKeys.publicSettings,
    queryFn: async () => (await loadUsageApi()).usageApi.publicSettings(),
    enabled,
    staleTime: SETTINGS_STALE_MS,
    retry: retryPublicNonTimeout,
  });
}

export function useLoginAgreement(enabled: boolean) {
  return useQuery({
    queryKey: relayQueryKeys.agreement,
    queryFn: () => relayAccountApi.loginAgreement(),
    enabled,
    staleTime: 10 * 60_000,
    retry: retryPublicNonTimeout,
  });
}
