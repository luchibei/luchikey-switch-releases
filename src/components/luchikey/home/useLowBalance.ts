import { useState } from "react";
import type { Profile } from "@/lib/api/relayProfile";
import { useProfile } from "../account/accountQueries";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { usePublicSettings, useRelayDashboard } from "../account/queries";
import {
  dismissLowBalance,
  isLowBalanceDismissed,
  lowBalanceLevel,
  resolveLowBalanceThreshold,
  type LowBalanceLevel,
  type ThresholdSource,
} from "./lowBalance";

export interface LowBalanceAlert {
  level: LowBalanceLevel;
  /** 可用余额（美元，和会员卡上的一致） */
  balance: number;
  /** 按多少美元提醒 */
  threshold: number;
  source: ThresholdSource;
  userId: number;
}

interface QueryLike {
  data?: unknown;
  isError?: boolean;
  fetchStatus?: string;
}

interface ProfileQueryLike extends QueryLike {
  data?: Profile;
}

/** 有结果了，或者取不到 / 没人在取：可以按现有的算了（免得横幅先出来又消失） */
function settled(query: QueryLike): boolean {
  return (
    query.data !== undefined ||
    query.isError === true ||
    query.fetchStatus !== "fetching"
  );
}

/** 账号资料：有了或确定取不到才算数（还没取到时不按站点默认值先提醒，免得资料到了又翻过来） */
function profileSettled(query: ProfileQueryLike): boolean {
  return query.data !== undefined || query.isError === true;
}

/**
 * 登录了、余额低于提醒金额（或用完了）时给出提醒内容，否则 null。
 * 余额用会员卡上的可用余额（仪表盘数据）；提醒金额还没定下来时先不提醒。
 * 首页横幅和钱包栏的会员卡都用它：账号资料（里面有用户自己设的提醒金额）登录后就去取，
 * 两处共用同一个查询，不会重复请求，也不会一个按用户金额、一个按站点默认值。
 */
export function useLowBalance(): LowBalanceAlert | null {
  const { signedIn, status } = useRelayAccount();
  const dashboard = useRelayDashboard();
  const settings = usePublicSettings();
  const profile: ProfileQueryLike = useProfile();
  const userId = status?.user?.id;
  const stats = dashboard.data;
  if (!signedIn || userId === undefined || !stats) return null;
  if (!profileSettled(profile) || !settled(settings)) return null;
  // 资料是别的账号的（刚换号、缓存还没清）：不用它的提醒金额
  const ownProfile = profile.data?.id === userId ? profile.data : undefined;
  const threshold = resolveLowBalanceThreshold({
    notify: ownProfile?.balanceNotify,
    totalRecharged: ownProfile?.totalRecharged,
    siteEnabled: settings.data?.balanceLowNotifyEnabled,
    siteThreshold: settings.data?.balanceLowNotifyThreshold,
  });
  const balance = stats.availableBalance;
  const level = lowBalanceLevel(balance, threshold.value);
  if (!level) return null;
  return {
    level,
    balance,
    threshold: threshold.value,
    source: threshold.source,
    userId,
  };
}

/** 横幅的「先不提醒」：同一账号、同一余额不再提醒，余额一变就重新出来 */
export function useLowBalanceDismissal(alert: LowBalanceAlert | null) {
  // 存不进 sessionStorage 时，至少这次显示里关掉
  const [hiddenAt, setHiddenAt] = useState<string | null>(null);
  const marker = alert ? `${alert.userId}:${alert.balance}` : null;
  const dismissed =
    alert !== null &&
    (hiddenAt === marker || isLowBalanceDismissed(alert.userId, alert.balance));
  const dismiss = () => {
    if (!alert) return;
    dismissLowBalance(alert.userId, alert.balance);
    setHiddenAt(marker);
  };
  return { dismissed, dismiss };
}
