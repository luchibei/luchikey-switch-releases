import { useTranslation } from "react-i18next";
import { RefreshCw, Wallet } from "lucide-react";
import { PillButton, SheetHeader } from "@/components/luchikey/kit";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useRelayDashboard } from "../account/queries";
import { SignedOutWalletHero, WalletHero } from "./WalletHero";
import { WalletMoreLinks } from "./WalletMoreLinks";

/**
 * 钱包（风格 D）：大会员卡（余额）、充值（控制台窗口）、兑换码（原生）、订单等入口。
 * 页头固定在白纸顶上，下面的内容自己滚动；留白和首页一致，切页时内容不跳。
 */
export function WalletPage({
  onOpenUsage,
}: {
  /** 打开应用里的用量页（「使用记录」） */
  onOpenUsage?: () => void;
} = {}) {
  const { t } = useTranslation();
  const { signedIn, loading } = useRelayAccount();
  const dashboard = useRelayDashboard();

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
              onClick={() => void dashboard.refetch()}
            >
              {t("luchikey.home.refresh")}
            </PillButton>
          ) : undefined
        }
      />
      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        {/* 右边少 8px：常显的滚动条槽占着 8px，内容右边和页头右边对齐 */}
        <div className="flex flex-col gap-[26px] pb-6 pe-[22px] ps-[30px] pt-[22px]">
          {signedIn && <WalletHero />}
          {signedIn && <WalletMoreLinks onOpenUsage={onOpenUsage} />}
          {/* 还在读本机记住的登录时先不画：已登录的用户不会先闪一下「登录后查看…」 */}
          {!signedIn && !loading && <SignedOutWalletHero />}
        </div>
      </div>
    </>
  );
}
