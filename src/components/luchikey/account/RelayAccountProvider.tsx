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
import { useTranslation } from "react-i18next";
import {
  relayAccountApi,
  type RelayAccountStatus,
  type RelayDashboardStats,
  type RelayError,
} from "@/lib/api/relayAccount";
import { toast } from "@/lib/toast";
import { clearRelayConsoleLogin } from "@/lib/luchikey/console";
import { formatUsd } from "@/lib/luchikey/format";
import { clearStoredPayments } from "@/lib/luchikey/paymentStore";
import { isSignedOutError } from "@/lib/luchikey/relayErrors";
import { relayQueryKeys, useRelayStatus } from "./queries";
import { clearPendingProfileWrites } from "./accountQueries";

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

export interface RelayAccountContextValue {
  status: RelayAccountStatus | undefined;
  /** 还在读本机记住的登录（不联网，很快） */
  loading: boolean;
  signedIn: boolean;
  /** 用着用着登录失效了（显示「重新登录」横幅） */
  sessionExpired: boolean;
  /** 登录是因为什么失效的（账号被停用时提示不一样） */
  sessionError: RelayError | null;
  /** 整窗显示登录页 */
  loginOpen: boolean;
  openLogin: () => void;
  /** 「先不登录」：关掉登录页，以后启动也不先显示 */
  skipLogin: () => void;
  completeLogin: (status: RelayAccountStatus) => void;
  signOut: () => Promise<void>;
  /**
   * 网关那边已经作废了这个应用的登录（改密码、换邮箱、退出所有设备成功后，后端也已经忘掉了
   * 会话）：清掉账号数据，打开登录页并显示 `notice`。
   */
  endSession: (notice: LoginNotice) => Promise<void>;
  /** 登录页上要显示的说明（没有时 null） */
  loginNotice: LoginNotice | null;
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
}

const RelayAccountContext = createContext<RelayAccountContextValue | null>(
  null,
);

export function RelayAccountProvider({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const statusQuery = useRelayStatus();
  const status = statusQuery.data;
  const [loginRequested, setLoginRequested] = useState<boolean | null>(null);
  const [sessionError, setSessionError] = useState<RelayError | null>(null);
  const [loginNotice, setLoginNotice] = useState<LoginNotice | null>(null);
  const [watchUntil, setWatchUntil] = useState(0);
  const baseline = useRef<number | null>(null);

  /** 丢掉缓存里的账号数据（余额、Key……），免得换了账号还显示上一个的 */
  const dropAccountData = useCallback(() => {
    clearPendingProfileWrites(queryClient);
    clearStoredPayments();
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

  const reportError = useCallback(
    (error: unknown) => {
      if (!isSignedOutError(error)) return;
      setSessionError(error);
      // 后端已经清掉会话：重读状态，界面回到未登录；上一个账号的数据不留
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.status });
      // 可能正在查询缓存的通知里：等这一轮通知发完再删
      queueMicrotask(dropAccountData);
    },
    [queryClient, dropAccountData],
  );

  // 任何账号查询报「登录已失效」都走同一处
  useEffect(() => {
    const cache = queryClient.getQueryCache();
    return cache.subscribe((event) => {
      if (event.type !== "updated") return;
      const [scope, name] = event.query.queryKey as readonly unknown[];
      if (scope !== relayQueryKeys.all[0] || name === "status") return;
      reportError(event.query.state.error);
    });
  }, [queryClient, reportError]);

  const signedIn = status?.signedIn === true;
  // 启动时：没登录、也没选过「先不登录」，先显示登录页
  const loginOpen =
    !signedIn && (loginRequested ?? (statusQuery.isSuccess && !readSkipped()));

  const openLogin = useCallback(() => setLoginRequested(true), []);

  const skipLogin = useCallback(() => {
    writeSkipped(true);
    setLoginRequested(false);
    setLoginNotice(null);
  }, []);

  /** 控制台窗口里的网页登录是另一份：清掉，免得窗口里留着别的账号（充值会充到那个账号上） */
  const clearConsoleLogin = useCallback(async () => {
    try {
      await clearRelayConsoleLogin(t("luchikey.account.windowTitle"));
    } catch (error) {
      console.warn("[luchikey] Failed to clear the console login", error);
    }
  }, [t]);

  const completeLogin = useCallback(
    (next: RelayAccountStatus) => {
      dropAccountData();
      queryClient.setQueryData(relayQueryKeys.status, next);
      setSessionError(null);
      setLoginNotice(null);
      setLoginRequested(false);
      writeSkipped(false);
      void clearConsoleLogin();
    },
    [queryClient, dropAccountData, clearConsoleLogin],
  );

  const signOut = useCallback(async () => {
    await relayAccountApi.logout();
    await clearConsoleLogin();
    // 先让状态失效通知界面切为未登录，再清空账号缓存，避免活跃查询趁间隙重取报失效
    await queryClient.invalidateQueries({ queryKey: relayQueryKeys.status });
    dropAccountData();
    setSessionError(null);
    setLoginNotice(null);
    setLoginRequested(false);
  }, [queryClient, dropAccountData, clearConsoleLogin]);

  const endSession = useCallback(
    async (notice: LoginNotice) => {
      // 先打开登录页、放好说明：下面重读状态时界面直接从账号页换到登录页，不闪「未登录」的首页
      setLoginNotice(notice);
      setLoginRequested(true);
      // 先让界面知道已经退出（各个查询随之停下），再丢缓存：反过来的话，还开着的查询会马上
      // 重查一次、拿到「没登录」，冒出一句「登录已失效」
      await queryClient.invalidateQueries({ queryKey: relayQueryKeys.status });
      dropAccountData();
      setSessionError(null);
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

  useEffect(() => {
    if (!signedIn || watchUntil === 0) return;
    const timer = setInterval(() => {
      if (Date.now() > watchUntil) {
        setWatchUntil(0);
        return;
      }
      if (typeof document !== "undefined" && document.hidden) return;
      void queryClient
        .fetchQuery({
          queryKey: relayQueryKeys.dashboard,
          queryFn: () => relayAccountApi.dashboard(),
          staleTime: 0,
        })
        .then((stats) => {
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
            setWatchUntil(0);
          }
        })
        .catch(() => {
          // 暂时连不上：下一轮再看（登录失效由查询缓存那边统一处理）
        });
    }, RECHARGE_POLL_MS);
    return () => clearInterval(timer);
  }, [signedIn, watchUntil, queryClient, t, i18n.language]);

  const value = useMemo<RelayAccountContextValue>(
    () => ({
      status,
      loading: statusQuery.isLoading,
      signedIn,
      sessionExpired: sessionError !== null && !signedIn,
      sessionError: signedIn ? null : sessionError,
      loginOpen,
      openLogin,
      skipLogin,
      completeLogin,
      signOut,
      endSession,
      loginNotice,
      showLoginNotice: setLoginNotice,
      watchRecharge,
      stopRechargeWatch,
      reportError,
    }),
    [
      status,
      statusQuery.isLoading,
      signedIn,
      sessionError,
      loginOpen,
      openLogin,
      skipLogin,
      completeLogin,
      signOut,
      endSession,
      loginNotice,
      watchRecharge,
      stopRechargeWatch,
      reportError,
    ],
  );

  return (
    <RelayAccountContext.Provider value={value}>
      {children}
    </RelayAccountContext.Provider>
  );
}

export function useRelayAccount(): RelayAccountContextValue {
  const value = useContext(RelayAccountContext);
  if (!value) {
    throw new Error("useRelayAccount must be used inside RelayAccountProvider");
  }
  return value;
}
