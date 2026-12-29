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
import { focusManager, useQueryClient } from "@tanstack/react-query";
import { isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  isRelayError,
  relayAccountApi,
  type RelayAccountStatus,
  type RelayDashboardStats,
  type RelayError,
} from "@/lib/api/relayAccount";
import { reportFrontendError } from "@/lib/frontendLogger";
import { toast } from "@/lib/toast";
import { clearRelayConsoleLogin } from "@/lib/luchikey/console";
import { formatUsd } from "@/lib/luchikey/format";
import { clearStoredPayments } from "@/lib/luchikey/paymentStore";
import { setPreferredRelayOrigin } from "@/lib/luchikey/preferredRelayOrigin";
import { stopSubscriptionWatch } from "@/lib/luchikey/subscriptionWatch";
import {
  isSignedOutError,
  relayErrorMessage,
} from "@/lib/luchikey/relayErrors";

/** 账号被停用（网关按登录失效处理）：横幅与登录页要说真实原因，不说「登录已过期」 */
export const ACCOUNT_DISABLED_REASONS: ReadonlySet<string> = new Set([
  "USER_NOT_ACTIVE",
  "USER_INACTIVE",
]);

export function formatSessionExpiredMessage(
  t: TFunction,
  error: unknown,
): string {
  return isRelayError(error) &&
    error.reason &&
    ACCOUNT_DISABLED_REASONS.has(error.reason)
    ? relayErrorMessage(t, error)
    : t("luchikey.home.expiredBanner");
}
import { clearAccountSectionIntent } from "../accountPage/accountSections";
import { clearCreateKeyIntent } from "../keys/createKeyIntent";
import { clearNoticePreviewCache } from "../notices/noticeMarkdownPreview";
import { clearPriceViewIntent } from "../prices/priceIntent";
import { clearStatusIntent } from "../status/statusIntent";
import { clearUsageViewIntent } from "../usage/usageViewIntent";
import { clearRedeemFocusIntent } from "../wallet/redeemIntent";
import { clearShopVisit } from "../wallet/shopReturn";
import { clearLotteryIntent } from "../lottery/lotteryIntent";
import { clearPelicanIntent } from "../pelican/pelicanIntent";
import {
  isPublicRelayQueryKey,
  recoverQueriesOnMirrorSwitch,
  relayQueryKeys,
  useRelayStatus,
} from "./queries";
import { clearPendingProfileWrites } from "./profileWriteQueue";

/**
 * 换账号、退出时不丢的查询：登录状态，和登录页上不分账号的公开数据（站点设置、登录协议、
 * 图形验证码）。丢了验证码，登录页开着时用户看着的那张会被换掉。
 */
const KEPT_ACROSS_ACCOUNTS: ReadonlySet<string> = new Set([
  "status",
  "public-settings",
  "agreement",
  "captcha",
]);

/** 用户点过「先不登录」：启动时不再先显示登录页 */
const SKIP_LOGIN_STORAGE_KEY = "luchikey-login-skipped";
/** 换账号或退出时需一起清掉的账号相关本地状态键 */
const ACCOUNT_LOCAL_STORAGE_KEYS = [
  "luchikey-usage-filters",
  "luchikey-topup-last",
  "luchikey-orders-filter",
  "luchikey-tickets-filter",
  "luchikey.hub.recent",
  "luchikey.keys.listPrefs.v1",
  "luchikey.prices.filters.v1",
  "luchikey.prices.currency.v1",
  "luchikey.prices.favorites.v1",
] as const;
/** 打开充值后盯余额多久、多久看一次（到账了提示一下） */
const RECHARGE_WATCH_MS = 10 * 60_000;
const RECHARGE_POLL_MS = 15_000;

function readSkipped(): boolean {
  try {
    return localStorage.getItem(SKIP_LOGIN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeSkipped(skipped: boolean) {
  try {
    if (skipped) localStorage.setItem(SKIP_LOGIN_STORAGE_KEY, "1");
    else localStorage.removeItem(SKIP_LOGIN_STORAGE_KEY);
  } catch {
    // 存不了：下次启动再显示一次登录页
  }
}

/**
 * 回到登录页时给用户的说明（邮箱预先填好）：改密码、换登录邮箱、退出所有设备、重设密码之后，
 * 网关已经作废了这个应用的登录。
 */
export interface LoginNotice {
  kind:
    | "passwordChanged"
    | "emailBound"
    | "emailChanged"
    | "signedOutEverywhere"
    | "passwordReset";
  /** 登录页上预先填好的邮箱（换邮箱后是新邮箱） */
  email: string;
}

export interface RelayAccountStateValue {
  status: RelayAccountStatus | undefined;
  /** 还在读本机记住的登录（不联网，很快） */
  loading: boolean;
  signedIn: boolean;
  /** 用着用着登录失效了（显示「重新登录」横幅） */
  sessionExpired: boolean;
  /** 登录是因为什么失效的（账号被停用时提示不一样） */
  sessionError: RelayError | null;
  /** 用户从登录页临时跳去「检查代理 / 看看价格」（未永久跳过登录，不触发 AfterLogin 弹窗） */
  loginTemporarilyClosed: boolean;
}

export interface RelayAccountTransientValue {
  /** 整窗显示登录页 */
  loginOpen: boolean;
  /** 登录页上要显示的说明（没有时 null） */
  loginNotice: LoginNotice | null;
  /** 网关离线 / 5xx（不阻塞整页操作，用于顶部提示引导重试或检查代理） */
  gatewayError: string | null;
}

export interface RelayAccountActionsValue {
  openLogin: () => void;
  /** 临时收起登录页（不写入跳过标记，供「检查代理 / 看看价格」使用） */
  closeLogin: () => void;
  /** 「先不登录」：关掉登录页，以后启动也不先显示 */
  skipLogin: () => void;
  completeLogin: (status: RelayAccountStatus) => void;
  signOut: () => Promise<void>;
  /**
   * 网关那边已经作废了这个应用的登录（改密码、换邮箱、退出所有设备成功后，后端也已经忘掉了
   * 会话）：清掉账号数据，打开登录页并显示 `notice`。
   */
  endSession: (notice: LoginNotice) => Promise<void>;
  /** 登录页上显示说明：重设密码成功后在登录页里用 */
  showLoginNotice: (notice: LoginNotice | null) => void;
  /** 打开了充值页：接下来几分钟盯着余额，到账了提示 */
  watchRecharge: () => void;
  /** 不再盯余额（应用里的充值对话框自己看到了到账，不用再提示一次） */
  stopRechargeWatch: () => void;
  /**
   * 兑换、新建、删除这类不走查询的操作出错时调用：如果是登录失效，界面回到未登录状态
   * （查询的错误已经统一处理，不用调）。
   */
  reportError: (error: unknown) => void;
  retryGateway: () => void;
  dismissGatewayError: () => void;
}

export interface RelayAccountContextValue
  extends RelayAccountStateValue,
    RelayAccountActionsValue {}

const DEFAULT_TRANSIENT_STATE: RelayAccountTransientValue = {
  loginOpen: false,
  loginNotice: null,
  gatewayError: null,
};

const RelayAccountStateContext = createContext<RelayAccountStateValue | null>(
  null,
);
const RelayAccountTransientContext = createContext<RelayAccountTransientValue>(
  DEFAULT_TRANSIENT_STATE,
);
const RelayAccountActionsContext =
  createContext<RelayAccountActionsValue | null>(null);

const NOOP_REPORT_ERROR = (_error: unknown) => {};

export function RelayAccountProvider({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const statusQuery = useRelayStatus();
  const status = statusQuery.data;
  const [loginRequested, setLoginRequested] = useState<boolean | null>(null);
  const [loginTemporarilyClosed, setLoginTemporarilyClosed] = useState(false);
  const [sessionError, setSessionError] = useState<RelayError | null>(null);
  const [loginNotice, setLoginNotice] = useState<LoginNotice | null>(null);
  const [gatewayError, setGatewayError] = useState<string | null>(null);
  const [watchUntil, setWatchUntil] = useState(0);
  const tRef = useRef(t);
  tRef.current = t;
  const baseline = useRef<number | null>(null);
  const signOutInFlightRef = useRef(false);
  const dropScheduledRef = useRef(false);
  const consoleClearPendingRef = useRef(false);
  const sessionGenRef = useRef(0);

  /** 丢掉缓存里的账号数据（余额、Key……），免得换了账号还显示上一个的 */
  const dropAccountData = useCallback(() => {
    clearPendingProfileWrites(queryClient);
    clearStoredPayments();
    clearShopVisit();
    void import("@/lib/api/relayTickets")
      .then((mod) => {
        (
          mod as { clearTicketIdempotencyState?: () => void }
        ).clearTicketIdempotencyState?.();
      })
      .catch(() => {
        // 工单模块按需加载失败时跳过
      });
    clearAccountSectionIntent();
    clearCreateKeyIntent();
    clearPriceViewIntent();
    clearStatusIntent();
    clearUsageViewIntent();
    clearRedeemFocusIntent();
    clearLotteryIntent();
    clearPelicanIntent();
    clearNoticePreviewCache();
    void import("../studio/useOpenStudio")
      .then((mod) => {
        mod.resetStudioLaunchState?.();
      })
      .catch(() => {
        // 工作台模块按需加载失败时跳过
      });
    setGatewayError(null);
    stopSubscriptionWatch();
    for (const key of ACCOUNT_LOCAL_STORAGE_KEYS) {
      try {
        localStorage.removeItem(key);
      } catch {
        // 无 localStorage 或被沙箱禁用时跳过
      }
    }
    const predicate = (query: { queryKey: readonly unknown[] }) =>
      !KEPT_ACROSS_ACCOUNTS.has(String(query.queryKey[1]));
    void queryClient.cancelQueries({
      queryKey: relayQueryKeys.all,
      predicate,
    });
    queryClient.removeQueries({
      queryKey: relayQueryKeys.all,
      predicate,
    });
    baseline.current = null;
    setWatchUntil(0);
  }, [queryClient]);

  /** 控制台窗口里的网页登录是另一份：清掉，免得窗口里留着别的账号（充值会充到那个账号上） */
  const clearConsoleLogin = useCallback(async () => {
    try {
      await clearRelayConsoleLogin(
        tRef.current("luchikey.account.windowTitle"),
      );
    } catch (error) {
      reportFrontendError(
        "[luchikey] Failed to clear the console login",
        error,
      );
    }
  }, []);

  const reportError = useCallback(
    (error: unknown) => {
      if (!isSignedOutError(error)) return;
      setSessionError((previous) => {
        if (
          previous &&
          isRelayError(previous) &&
          previous.reason &&
          (!isRelayError(error) || !error.reason)
        ) {
          return previous;
        }
        return error;
      });
      const wasSignedIn =
        queryClient.getQueryData<RelayAccountStatus>(relayQueryKeys.status)
          ?.signedIn === true;
      if (wasSignedIn) {
        consoleClearPendingRef.current = true;
        // 统一转为未盖屏状态，走全局过期横幅，不强行整窗覆盖打断用户当前操作
        setLoginRequested(false);
        setLoginTemporarilyClosed(false);
      }
      // 先在本地状态同步标记已退出，阻断紧接着触发的新查询与跨账号复用
      queryClient.setQueryData<RelayAccountStatus | undefined>(
        relayQueryKeys.status,
        (current) =>
          current?.signedIn
            ? { ...current, signedIn: false, user: null }
            : current,
      );
      // 后端已经清掉会话：重读状态，界面回到未登录；上一个账号的数据不留
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.status });
      if (dropScheduledRef.current) return;
      dropScheduledRef.current = true;
      const gen = sessionGenRef.current;
      // 可能正在查询缓存的通知里：等这一轮通知发完再删，并合并同微任务内的重复清理；代次守卫防重登竞态误删
      queueMicrotask(() => {
        dropScheduledRef.current = false;
        if (gen !== sessionGenRef.current) {
          consoleClearPendingRef.current = false;
          return;
        }
        const shouldClearConsole = consoleClearPendingRef.current;
        consoleClearPendingRef.current = false;
        dropAccountData();
        if (shouldClearConsole) {
          void clearConsoleLogin();
        }
      });
    },
    [queryClient, dropAccountData, clearConsoleLogin],
  );

  // 仅与本机命令或无需网关健康状态的查询名；其成功不应清掉真实的网关离线横幅
  const LOCAL_ONLY_QUERY_NAMES = useRef(
    new Set(["status", "local-mcp-servers", "mcp-tool-versions", "qr"]),
  );

  // 任何账号查询报「登录已失效」或网关离线/服务异常都走同一处
  useEffect(() => {
    const cache = queryClient.getQueryCache();
    return cache.subscribe((event) => {
      if (event.type !== "updated") return;
      const [scope, name] = event.query.queryKey as readonly unknown[];
      if (scope !== relayQueryKeys.all[0]) return;
      if (event.query.state.status === "success") {
        if (!LOCAL_ONLY_QUERY_NAMES.current.has(String(name))) {
          setGatewayError(null);
        }
        return;
      }
      const err = event.query.state.error;
      if (!err) return;
      if (name !== "status" && !isPublicRelayQueryKey(event.query.queryKey)) {
        reportError(err);
      }
      if (
        event.query.state.status === "error" &&
        isRelayError(err) &&
        (err.kind === "network" ||
          err.kind === "server" ||
          err.kind === "timeout")
      ) {
        setGatewayError(relayErrorMessage(t, err));
      }
    });
  }, [queryClient, reportError, t]);

  const retryGateway = useCallback(() => {
    void queryClient.refetchQueries({
      queryKey: relayQueryKeys.all,
      predicate: (query) => query.state.status === "error",
    });
  }, [queryClient]);

  const dismissGatewayError = useCallback(() => {
    setGatewayError(null);
  }, []);

  // 镜像域切换或故障转移生效时，同步 relay.ts 模块域、清掉陈旧离线横幅并自动恢复出错查询
  const lastMirrorSignatureRef = useRef<string | null>(null);
  const currentEffectiveOrigin = status?.effectiveOrigin ?? null;
  const currentPreferredOrigin = status?.preferredOrigin ?? null;
  useEffect(() => {
    setPreferredRelayOrigin(currentEffectiveOrigin);
    if (!status) return;
    const signature = `${currentPreferredOrigin ?? ""}::${currentEffectiveOrigin ?? ""}`;
    if (
      lastMirrorSignatureRef.current !== null &&
      lastMirrorSignatureRef.current !== signature
    ) {
      setGatewayError(null);
      recoverQueriesOnMirrorSwitch(queryClient);
    }
    lastMirrorSignatureRef.current = signature;
  }, [status, currentEffectiveOrigin, currentPreferredOrigin, queryClient]);

  // 切回前台、网络恢复或系统休眠唤醒时，自动刷新登录状态与通道健康；
  // visibilitychange 设最小 15s 冷却，避免高频 Alt+Tab 触发冗余系统凭据库 IPC 与网关请求风暴。
  const lastVisibleRefreshAtRef = useRef(0);
  useEffect(() => {
    const VISIBLE_REFRESH_COOLDOWN_MS = 15_000;
    const refreshOnResume = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      lastVisibleRefreshAtRef.current = Date.now();
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.status });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.channelStatus,
      });
    };
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        const now = Date.now();
        if (
          now - lastVisibleRefreshAtRef.current <
          VISIBLE_REFRESH_COOLDOWN_MS
        ) {
          return;
        }
        refreshOnResume();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("online", refreshOnResume);
    }
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    if (isTauri()) {
      void listen("luchikey://system-resumed", refreshOnResume)
        .then((off) => {
          if (disposed) off();
          else unlisten = off;
        })
        .catch(() => {
          // 非 Tauri 或监听失败时忽略
        });
    }
    return () => {
      disposed = true;
      unlisten?.();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("online", refreshOnResume);
      }
    };
  }, [queryClient]);

  const signedIn = status?.signedIn === true;
  // 启动时：没登录、也没选过「先不登录」，先显示登录页
  const loginOpen =
    !signedIn && (loginRequested ?? (statusQuery.isSuccess && !readSkipped()));

  const openLogin = useCallback(() => {
    setLoginTemporarilyClosed(false);
    setLoginRequested(true);
  }, []);

  const closeLogin = useCallback(() => {
    setLoginTemporarilyClosed(true);
    setLoginRequested(false);
  }, []);

  const skipLogin = useCallback(() => {
    writeSkipped(true);
    setLoginTemporarilyClosed(false);
    setLoginRequested(false);
    setLoginNotice(null);
  }, []);

  const completeLogin = useCallback(
    (next: RelayAccountStatus) => {
      sessionGenRef.current += 1;
      dropAccountData();
      queryClient.setQueryData(relayQueryKeys.status, next);
      setSessionError(null);
      setLoginNotice(null);
      setLoginTemporarilyClosed(false);
      setLoginRequested(false);
      writeSkipped(false);
      void clearConsoleLogin();
    },
    [queryClient, dropAccountData, clearConsoleLogin],
  );

  const signOut = useCallback(async () => {
    if (signOutInFlightRef.current) return;
    signOutInFlightRef.current = true;
    sessionGenRef.current += 1;
    const gen = sessionGenRef.current;
    try {
      // 先同步取消订阅状态并置为已退出、清空账号缓存，再调用后端注销（避免等待 /auth/logout 期间界面卡顿或查询读到 NotSignedIn 误报失效）
      void queryClient.cancelQueries({ queryKey: relayQueryKeys.all });
      queryClient.setQueryData<RelayAccountStatus | undefined>(
        relayQueryKeys.status,
        (current) =>
          current?.signedIn
            ? { ...current, signedIn: false, user: null }
            : current,
      );
      dropAccountData();
      setSessionError(null);
      setLoginNotice(null);
      setLoginTemporarilyClosed(false);
      setLoginRequested(false);
      await Promise.allSettled([relayAccountApi.logout(), clearConsoleLogin()]);
      if (gen !== sessionGenRef.current) return;
      await queryClient.invalidateQueries({ queryKey: relayQueryKeys.status });
    } finally {
      signOutInFlightRef.current = false;
    }
  }, [queryClient, dropAccountData, clearConsoleLogin]);

  const endSession = useCallback(
    async (notice: LoginNotice) => {
      sessionGenRef.current += 1;
      const gen = sessionGenRef.current;
      // 先打开登录页并同步清除本地账号数据，阻断活跃查询在 invalidateQueries 期间复用旧缓存
      setLoginNotice(notice);
      setLoginTemporarilyClosed(false);
      setLoginRequested(true);
      queryClient.setQueryData<RelayAccountStatus | undefined>(
        relayQueryKeys.status,
        (current) =>
          current?.signedIn
            ? { ...current, signedIn: false, user: null }
            : current,
      );
      dropAccountData();
      setSessionError(null);
      await queryClient.invalidateQueries({ queryKey: relayQueryKeys.status });
      if (gen !== sessionGenRef.current) return;
      await clearConsoleLogin();
    },
    [queryClient, dropAccountData, clearConsoleLogin],
  );

  const watchRecharge = useCallback(() => {
    baseline.current =
      queryClient.getQueryData<RelayDashboardStats>(relayQueryKeys.dashboard)
        ?.availableBalance ?? null;
    setWatchUntil(Date.now() + RECHARGE_WATCH_MS);
  }, [queryClient]);

  const stopRechargeWatch = useCallback(() => {
    baseline.current = null;
    setWatchUntil(0);
  }, []);

  const watchOwnerId = status?.user?.id ?? null;
  useEffect(() => {
    if (!signedIn || watchUntil === 0) return;
    let active = true;
    let probing = false;
    const ownerId = watchOwnerId;
    const probeBalance = () => {
      if (Date.now() > watchUntil) {
        setWatchUntil(0);
        return;
      }
      if (
        probing ||
        !focusManager.isFocused() ||
        (typeof document !== "undefined" && document.hidden)
      ) {
        return;
      }
      probing = true;
      void queryClient
        .fetchQuery({
          queryKey: relayQueryKeys.dashboard,
          queryFn: () => relayAccountApi.dashboard(),
          staleTime: 0,
        })
        .then((stats) => {
          if (!active) return;
          const current = queryClient.getQueryData<RelayAccountStatus>(
            relayQueryKeys.status,
          );
          if (!current?.signedIn || (current.user?.id ?? null) !== ownerId) {
            return;
          }
          const before = baseline.current;
          baseline.current = stats.availableBalance;
          if (before !== null && stats.availableBalance > before + 1e-9) {
            toast.success(
              t("luchikey.wallet.arrived", {
                amount: formatUsd(
                  stats.availableBalance - before,
                  i18n.language,
                ),
              }),
              { duration: 8000 },
            );
            // 加上的余额在网关那边记成一条兑换记录（充值入账也是当场兑换一张兑换码）：跟着刷新
            void queryClient.invalidateQueries({
              queryKey: relayQueryKeys.redeemHistory,
            });
            // 充值到账的同一个事务里网关会发抽奖次数：奖池、铃铛上的角标跟着刷新
            void queryClient.invalidateQueries({
              queryKey: relayQueryKeys.lottery,
            });
            setWatchUntil(0);
          }
        })
        .catch(() => {
          // 暂时连不上：下一轮再看（登录失效由查询缓存那边统一处理）
        })
        .finally(() => {
          probing = false;
        });
    };
    const pollWhenVisible = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      )
        return;
      probeBalance();
    };
    const timer = setInterval(pollWhenVisible, RECHARGE_POLL_MS);
    const handleVisibilityChange = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "visible"
      ) {
        probeBalance();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    const unsubscribeFocus = focusManager.subscribe((focused) => {
      if (focused !== false) pollWhenVisible();
    });
    return () => {
      active = false;
      clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener(
          "visibilitychange",
          handleVisibilityChange,
        );
      }
      unsubscribeFocus();
    };
  }, [signedIn, watchOwnerId, watchUntil, queryClient, t, i18n.language]);

  const actionsValue = useMemo<RelayAccountActionsValue>(
    () => ({
      openLogin,
      closeLogin,
      skipLogin,
      completeLogin,
      signOut,
      endSession,
      showLoginNotice: setLoginNotice,
      watchRecharge,
      stopRechargeWatch,
      reportError,
      retryGateway,
      dismissGatewayError,
    }),
    [
      openLogin,
      closeLogin,
      skipLogin,
      completeLogin,
      signOut,
      endSession,
      watchRecharge,
      stopRechargeWatch,
      reportError,
      retryGateway,
      dismissGatewayError,
    ],
  );

  const stateValue = useMemo<RelayAccountStateValue>(
    () => ({
      status,
      loading: statusQuery.isLoading,
      signedIn,
      sessionExpired: sessionError !== null && !signedIn,
      sessionError: signedIn ? null : sessionError,
      loginTemporarilyClosed: !signedIn && loginTemporarilyClosed,
    }),
    [
      status,
      statusQuery.isLoading,
      signedIn,
      sessionError,
      loginTemporarilyClosed,
    ],
  );

  const transientValue = useMemo<RelayAccountTransientValue>(
    () => ({
      loginOpen,
      loginNotice,
      gatewayError,
    }),
    [loginOpen, loginNotice, gatewayError],
  );

  return (
    <RelayAccountActionsContext.Provider value={actionsValue}>
      <RelayAccountStateContext.Provider value={stateValue}>
        <RelayAccountTransientContext.Provider value={transientValue}>
          {children}
        </RelayAccountTransientContext.Provider>
      </RelayAccountStateContext.Provider>
    </RelayAccountActionsContext.Provider>
  );
}

export function useRelayTransientState(): RelayAccountTransientValue {
  return useContext(RelayAccountTransientContext);
}

export function useRelayAccountActions(): RelayAccountActionsValue {
  const actions = useContext(RelayAccountActionsContext);
  if (!actions) {
    throw new Error(
      "useRelayAccountActions must be used inside RelayAccountProvider",
    );
  }
  return actions;
}

export function useOptionalRelayAccountActions(): RelayAccountActionsValue | null {
  return useContext(RelayAccountActionsContext);
}

export function useRelayErrorReporter(): (error: unknown) => void {
  return (
    useContext(RelayAccountActionsContext)?.reportError ?? NOOP_REPORT_ERROR
  );
}

export function useOptionalRelayAccount(): RelayAccountContextValue | null {
  const state = useContext(RelayAccountStateContext);
  const actions = useContext(RelayAccountActionsContext);
  return useMemo(
    () => (state && actions ? { ...state, ...actions } : null),
    [state, actions],
  );
}

export function useRelayAccount(): RelayAccountContextValue {
  const value = useOptionalRelayAccount();
  if (!value) {
    throw new Error("useRelayAccount must be used inside RelayAccountProvider");
  }
  return value;
}
