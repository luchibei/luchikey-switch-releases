import { useQueries } from "@tanstack/react-query";
import { RELAY_APPS } from "@/config/edition";
import { isKeyExpiredByTime } from "@/lib/luchikey/keyTools";
import { findRelayProvider } from "@/lib/luchikey/relay";
import { isStudioManagedKey } from "@/lib/luchikey/studioKeys";
import { providersQueryOptions } from "@/lib/query";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useRelayDashboard, useRelayKeys } from "../account/queries";

/** 点过「×」的账号（本机记住，换账号各算各的） */
const HIDDEN_STORAGE_PREFIX = "luchikey-onboarding-hidden:";

export interface OnboardingProgress {
  /** 账号有可用余额（> 0） */
  hasBalance: boolean;
  /** 账号里有 Key */
  hasKey: boolean;
  /** 至少一个工具配过中转站 */
  toolConfigured: boolean;
  /** 用过（有请求记录） */
  hasRequests: boolean;
  /** 要不要显示新手三步 */
  visible: boolean;
  /** 「×」：这个账号以后不再显示 */
  hide: () => void;
}

function storageKey(userId: number): string {
  return `${HIDDEN_STORAGE_PREFIX}${userId}`;
}

function readHidden(userId: number): boolean {
  try {
    return window.localStorage.getItem(storageKey(userId)) === "1";
  } catch {
    // 存储不可用：当作没隐藏过
    return false;
  }
}

function writeHidden(userId: number): void {
  try {
    window.localStorage.setItem(storageKey(userId), "1");
  } catch {
    // 存不进去：这次显示里关掉就行（组件自己记着）
  }
}

/** 三个工具里有没有配过中转站卡片（读本机的供应商列表，和工具色块共用缓存） */
function useAnyToolConfigured(): boolean | undefined {
  const results = useQueries({
    queries: RELAY_APPS.map((appId) => providersQueryOptions(appId)),
  });
  if (results.some((result) => result.data === undefined)) return undefined;
  return RELAY_APPS.some((appId, index) => {
    const providers = results[index]?.data?.providers ?? {};
    return findRelayProvider(appId, providers) !== undefined;
  });
}

/**
 * 新手三步的进度。还在读（Key、用量、本机配置）时返回 null，免得卡片先出来又消失。
 * 没有 Key 或还没配工具时显示；已经有 Key 而且用过（有请求）的老用户不显示。
 */
export function useOnboardingProgress(): OnboardingProgress | null {
  const { signedIn, status } = useRelayAccount();
  const keys = useRelayKeys();
  const dashboard = useRelayDashboard();
  const toolConfigured = useAnyToolConfigured();
  const userId = status?.user?.id;
  if (!signedIn || userId === undefined) return null;
  if (!keys.data || !dashboard.data || toolConfigured === undefined) {
    return null;
  }
  const stats = dashboard.data;
  const hasBalance = stats.availableBalance > 0;
  const hasKey = keys.data.some(
    (key) =>
      !isStudioManagedKey(key) &&
      key.status === "active" &&
      !isKeyExpiredByTime(key),
  );
  const hasRequests = (stats.totalRequests ?? 0) > 0 || stats.todayRequests > 0;
  const needed = !hasKey || !toolConfigured || !hasRequests;
  const seasoned = hasKey && hasRequests;
  return {
    hasBalance,
    hasKey,
    toolConfigured,
    hasRequests,
    visible: needed && !seasoned && !readHidden(userId),
    hide: () => writeHidden(userId),
  };
}
