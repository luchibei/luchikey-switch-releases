import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Wallet } from "lucide-react";
import { PillButton, SheetHeader } from "@/components/luchikey/kit";
import { SecurityTotpNudgeBanner } from "../account/SecurityTotpNudgeBanner";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { relayQueryKeys, useRelayDashboard } from "../account/queries";
import { CouponsSection } from "./coupons/CouponsSection";
import { couponKeys } from "./coupons/couponQueries";
import { refreshPaymentSwitches } from "./payment/paymentSwitches";
import { useTopUpState } from "./payment/useTopUpState";
import { RedeemHistory } from "./RedeemHistory";
import { PlatformQuotasSection } from "./PlatformQuotasSection";
import { SubscriptionSection } from "./subscriptions/SubscriptionSection";
import { SignedOutWalletHero, WalletHero } from "./WalletHero";
import { WalletMoreLinks } from "./WalletMoreLinks";

/**
 * 钱包（风格 D）：大会员卡（余额）、充值、兑换码、订阅与平台限额、订单等入口、我的优惠券，最下面是
 * 兑换记录（列表可能很长，放在入口后面，免得把「订单与其他」挤到下面去）。网关关了在线支付
 * 或余额直充时不显示优惠券（券只能在余额充值时用，和「全部功能」一致）。
 * 页头固定在白纸顶上，下面的内容自己滚动；留白和首页一致，切页时内容不跳。
 */
export function WalletPage({
  onOpenUsage,
  onOpenPrices,
  onOpenInvoices,
}: {
  /** 打开应用里的用量页（「使用记录」） */
  onOpenUsage?: () => void;
  /** 打开应用里的模型价格页 */
  onOpenPrices?: () => void;
  /** 打开应用里的自助开票页 */
  onOpenInvoices?: () => void;
} = {}) {
  const { t } = useTranslation();
  const { signedIn, loading, status } = useRelayAccount();
  const userId = status?.user?.id ?? null;
  const dashboard = useRelayDashboard();
  const queryClient = useQueryClient();
  const couponsOn = useTopUpState() === "available";
  // 刷新：余额、冻结金额（账号资料，余额明细的冻结和总余额两格）、订阅、平台限额、优惠券、
  // 兑换记录，还有支付开关（网关重新打开支付后「充值」马上回来）
  const refresh = () => {
    void dashboard.refetch();
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.profile });
    refreshPaymentSwitches(queryClient);
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.subscriptions,
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.platformQuotas,
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.redeemHistory,
    });
    void queryClient.invalidateQueries({
      queryKey: ["luchikey-relay", "billing"],
    });
    void queryClient.invalidateQueries({ queryKey: couponKeys.all });
  };

  return (
    <>
      <SheetHeader
        className="px-[30px] pt-6"
        icon={Wallet}
        tone="green"
        title={t("luchikey.wallet.title")}
        subtitle={t("luchikey.wallet.subtitle")}
        actions={
          signedIn ? (
            <PillButton
              variant="muted"
              icon={RefreshCw}
              loading={dashboard.isFetching}
              onClick={refresh}
            >
              {t("luchikey.home.refresh")}
            </PillButton>
          ) : undefined
        }
      />
      <div
        id="main-content"
        className="lk-page-scroll min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        {/* 右边少 8px：常显的滚动条槽占着 8px，内容右边和页头右边对齐 */}
        <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-[26px] pb-6 pe-[22px] ps-[30px] pt-[22px]">
          {signedIn && <SecurityTotpNudgeBanner />}
          {signedIn && <WalletHero onOpenPrices={onOpenPrices} />}
          {signedIn && <SubscriptionSection key={`sub-${userId ?? "guest"}`} />}
          {signedIn && <PlatformQuotasSection />}
          {signedIn && (
            <WalletMoreLinks
              onOpenUsage={onOpenUsage}
              onOpenPrices={onOpenPrices}
              onOpenInvoices={onOpenInvoices}
            />
          )}
          {/* 换账号时整节重新挂载：里面的筛选、对话框都复位 */}
          {signedIn && couponsOn && (
            <CouponsSection key={`coupons-${userId ?? "guest"}`} />
          )}
          {signedIn && <RedeemHistory />}
          {/* 还在读本机记住的登录时先不画：已登录的用户不会先闪一下「登录后查看…」 */}
          {!signedIn && !loading && <SignedOutWalletHero />}
        </div>
      </div>
    </>
  );
}
