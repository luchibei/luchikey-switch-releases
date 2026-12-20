import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { GatewaySettings } from "@/lib/api/relayUsage";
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

function badgeText(count: number): string {
  return count > BADGE_MAX ? `${BADGE_MAX}+` : String(count);
}

/**
 * 当前账号能看到的入口（全部功能页和快捷搜索共用）。公开设置不用登录也能读，所以没登录时
 * 也知道哪些功能开着。抽奖的剩余次数、工单的新回复写成角标。
 */
export function useHubItems({
  includePaletteOnly = false,
}: { includePaletteOnly?: boolean } = {}): HubItem[] {
  const { t } = useTranslation();
  const { signedIn } = useRelayAccount();
  const settings = useGatewaySettings().data;
  const draws = useLotteryDrawsAvailable();
  const ticketUnread = useTicketSummary().data?.unreadCount ?? 0;

  return useMemo(() => {
    const features = visibleFeatures(
      HUB_FEATURES,
      { signedIn, flags: hubFlagsOf(settings) },
      { includePaletteOnly },
    );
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
      const label = t(feature.labelKey);
      const hint = t(feature.hintKey);
      return {
        feature,
        label,
        hint,
        searchText: searchTextOf(feature, label, hint),
        badge: badges[feature.id],
      };
    });
  }, [t, signedIn, settings, includePaletteOnly, draws, ticketUnread]);
}
