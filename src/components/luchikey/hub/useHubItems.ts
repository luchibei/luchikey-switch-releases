import { useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { GatewaySettings } from "@/lib/api/relayUsage";
import type { Settings, VisibleApps } from "@/types";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useGatewaySettings } from "../account/queries";
import { useTicketSummary } from "../account/supportQueries";
import { useLotteryDrawsAvailable } from "../lottery/lotteryBadge";
import { HUB_FEATURES } from "./hubFeatures";
import { searchTextOf, visibleFeatures } from "./hubSearch";
import type { HubFeature, HubFlag } from "./hubTypes";

/** 角标的数字最多写到 99+ */
const BADGE_MAX = 99;

export interface HubBadge {
  /** 看得见的数字（99+） */
  text: string;
  /** 读屏念的整句 */
  label: string;
}

/** 画出来的一个入口：清单里的一项 + 翻好的文字 + 角标 */
export interface HubItem {
  feature: HubFeature;
  label: string;
  hint: string;
  searchText: string;
  badge?: HubBadge;
}

/** 公开设置里入口要看的开关；没取到时都当没开 */
export function hubFlagsOf(
  settings: GatewaySettings | undefined,
): Partial<Record<HubFlag, boolean>> {
  if (!settings) return {};
  return {
    lotteryEnabled: settings.lotteryEnabled,
    affiliateEnabled: settings.affiliateEnabled,
    supportTicketsEnabled: settings.supportTicketsEnabled,
    subscriptionEnabled: settings.subscriptionEnabled,
    // 网关关了余额直充时充值、优惠券（只能用在余额充值上）也没有意义；订单不看这个开关
    paymentEnabled: settings.paymentEnabled && !settings.paymentBalanceDisabled,
    mcpEnabled: settings.mcpEnabled,
    modelPlazaEnabled: settings.modelPlazaEnabled,
    availableChannelsEnabled: settings.availableChannelsEnabled,
    channelMonitorEnabled: settings.channelMonitorEnabled,
    pelicanShowcaseEnabled: settings.pelicanShowcaseEnabled,
  };
}

const FALLBACK_FEATURE_TEXT: Record<string, readonly [string, string]> = {
  accountSessions: ["登录设备", "查看当前在线设备与会话，支持远端踢出"],
  allFeatures: ["全部功能", "浏览中转站与本地工具的全部入口"],
  switchMirror: ["切换镜像线路", "手动指定或恢复自动选择中转站线路"],
  switchLanguage: ["切换界面语言", "原地切换应用显示语言"],
  settingsRouting: [
    "设置：本地路由",
    "本地代理端口、故障转移与 WebSocket 设置",
  ],
  settingsNetwork: ["设置：网络与代理", "全局代理、出口 IP 诊断与网络自检"],
  settingsData: ["设置：数据与同步", "WebDAV / S3 云同步、导入导出与日志"],
  settingsAbout: ["设置：关于与更新", "检查客户端更新、版本信息与协议"],
  networkSelfCheck: [
    "网络与代理自检",
    "检测镜像域连通性、本地代理端口与 WebSocket 状态",
  ],
  auth: ["授权中心", "管理本机各 CLI 工具的官方账号与托管登录"],
  toolClaudeDesktop: [
    "Claude Desktop 配置",
    "管理 Claude Desktop 供应商、3P 配置与高级设置",
  ],
  toolClaude: ["Claude Code 配置", "管理 Claude Code 供应商、路由与高级设置"],
  toolCodex: ["Codex 配置", "管理 Codex 供应商、路由与高级设置"],
  toolGemini: ["Gemini CLI 配置", "管理 Gemini CLI 供应商、路由与高级设置"],
  signOut: ["退出登录", "退出当前 LuchiKey 账号（已配置的 Key 不受影响）"],
};

function badgeText(count: number): string {
  return count > BADGE_MAX ? `${BADGE_MAX}+` : String(count);
}

function useOptionalSettingsVisibleApps(): VisibleApps | undefined {
  const queryClient = useContext(QueryClientContext);
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!queryClient) return () => {};
      return queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryKey[0] === "settings") {
          onStoreChange();
        }
      });
    },
    [queryClient],
  );
  const getSnapshot = useCallback(
    () => queryClient?.getQueryData<Settings>(["settings"])?.visibleApps,
    [queryClient],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => undefined);
}

/**
 * 当前账号能看到的入口（全部功能页和快捷搜索共用）。公开设置不用登录也能读，所以没登录时
 * 也知道哪些功能开着。抽奖的剩余次数、工单的新回复写成角标。
 */
export function useHubItems({
  includePaletteOnly = false,
  visibleApps: visibleAppsProp,
}: {
  includePaletteOnly?: boolean;
  visibleApps?: VisibleApps;
} = {}): HubItem[] {
  const { t } = useTranslation();
  const { signedIn } = useRelayAccount();
  const settings = useGatewaySettings().data;
  const cachedVisibleApps = useOptionalSettingsVisibleApps();
  const visibleApps = visibleAppsProp ?? cachedVisibleApps;
  const draws = useLotteryDrawsAvailable();
  const ticketUnread = useTicketSummary().data?.unreadCount ?? 0;

  return useMemo(() => {
    const features = visibleFeatures(
      HUB_FEATURES,
      { signedIn, flags: hubFlagsOf(settings) },
      { includePaletteOnly },
    ).filter((feature) => {
      if (feature.target.type !== "app" || !visibleApps) return true;
      return Boolean(visibleApps[feature.target.app]);
    });
    const badges: Record<string, HubBadge | undefined> = {
      lottery:
        draws > 0
          ? {
              text: badgeText(draws),
              label: t("luchikey.hub.drawsAvailable", { n: draws }),
            }
          : undefined,
      tickets:
        ticketUnread > 0
          ? {
              text: badgeText(ticketUnread),
              label: t("luchikey.nav.ticketsUnread", { n: ticketUnread }),
            }
          : undefined,
    };
    return features.map((feature) => {
      const fallback = FALLBACK_FEATURE_TEXT[feature.id];
      const label = fallback
        ? t(feature.labelKey, { defaultValue: fallback[0] })
        : t(feature.labelKey);
      const hint = fallback
        ? t(feature.hintKey, { defaultValue: fallback[1] })
        : t(feature.hintKey);
      return {
        feature,
        label,
        hint,
        searchText: searchTextOf(feature, label, hint),
        badge: badges[feature.id],
      };
    });
  }, [
    t,
    signedIn,
    settings,
    includePaletteOnly,
    visibleApps,
    draws,
    ticketUnread,
  ]);
}
