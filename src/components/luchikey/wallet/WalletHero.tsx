import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  CircleDollarSign,
  Info,
  LogIn,
  RefreshCw,
  ScrollText,
  Tags,
  TriangleAlert,
  Wallet,
} from "lucide-react";
import {
  MemberCard,
  MemberCardMeter,
  PillButton,
  RoundBadge,
} from "@/components/luchikey/kit";
import { fetchAutoCredit } from "@/lib/api/relayBilling";
import { formatUsd } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { primarySubscriptionMeter } from "@/lib/luchikey/subscription";
import { cn } from "@/lib/utils";
import { usePaymentCenter } from "./payment/PaymentCenter";
import { useTopUpState } from "./payment/useTopUpState";
import { staleText } from "../account/staleText";
import { useRelayAccountActions } from "../account/RelayAccountProvider";
import { useRelayDashboard, useRelaySignedIn } from "../account/queries";
import { useSubscriptions } from "../account/subscriptionQueries";
import { LotteryRechargeHint } from "../lottery/LotteryRechargeHint";
import { BalanceBreakdown } from "./BalanceBreakdown";
import { BillingLedgerDialog } from "./BillingLedgerDialog";
import { RedeemBox } from "./RedeemBox";

/** 余额还没取到（加载中、没取到）时卡上的占位 */
const NO_BALANCE = "—";

/**
 * 卡在左、操作在右；纸窄到放不下两列（basis 300 + 280）时操作换到卡下面。卡最宽 400，
 * 宽窗口里不会被拉成长条。
 */
const CARD_COLUMN_CLASS =
  "flex min-w-0 max-w-[400px] flex-[1_1_300px] flex-col";
const ACTION_COLUMN_CLASS = "flex min-w-0 flex-[1_1_280px] flex-col";

/**
 * 已登录：大会员卡 + 余额明细 + 充值 + 兑换码。
 * 大卡只放钱包栏那张卡没有的东西：可用余额主数、断网图标、主订阅进度。打码的账号（钱包栏卡和页头的
 * 账号胶囊都有）和「其中签到赠送」那一行（挪进下面的余额明细，带到期时间）不再放在卡上。
 */
export function WalletHero({
  onOpenPrices,
}: { onOpenPrices?: () => void } = {}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { openTopUp } = usePaymentCenter();
  const topUp = useTopUpState();
  const dashboard = useRelayDashboard();
  const subscriptions = useSubscriptions();
  const { data } = dashboard;
  const meter = subscriptions.data
    ? primarySubscriptionMeter(subscriptions.data)
    : null;
  // 网关关了在线支付或余额充值：不放「充值」，在按钮上面单独一行说明原因
  const balanceDisabled = topUp !== "available";
  // 只关了余额直充时还能买订阅；整个在线支付关了就指向下面的兑换码
  const disabledHint =
    topUp === "paymentOff"
      ? "luchikey.pay.paymentDisabled"
      : "luchikey.subscriptions.errors.balanceDisabled";

  const recharge = openTopUp;

  return (
    <div className="flex flex-wrap gap-5">
      <div className={cn(CARD_COLUMN_CLASS, "gap-2.5")}>
        <MemberCard
          variant="large"
          signedIn
          balance={data ? formatUsd(data.availableBalance, locale) : NO_BALANCE}
          // 连不上时显示上次的余额：卡上有「断网」图标，下面写是什么时候的数据
          stale={staleText(t, dashboard, locale)}
          meter={
            meter ? (
              <MemberCardMeter
                percent={meter.usedPercent}
                label={t("luchikey.subscriptions.memberMeterLabel", {
                  group: meter.groupName,
                })}
                hint={t("luchikey.subscriptions.memberMeterLeft", {
                  percent: meter.remainingPercent,
                })}
              />
            ) : undefined
          }
        />
        <BalanceProblem />
      </div>

      {/* 和卡等高时上下撑开：充值贴着卡顶，兑换码贴着卡底 */}
      <div className={cn(ACTION_COLUMN_CLASS, "justify-between gap-3")}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {balanceDisabled && (
            <p className="m-0 flex basis-full items-start gap-1.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
              <Info
                aria-hidden="true"
                className="lk-icon mt-px h-4 w-4 shrink-0 text-[var(--lk-ink-3)]"
              />
              {t(disabledHint)}
            </p>
          )}
          {!balanceDisabled && (
            <PillButton size="md" icon={CircleDollarSign} onClick={recharge}>
              {t("luchikey.wallet.recharge")}
            </PillButton>
          )}
          {onOpenPrices && (
            <PillButton
              variant="outline"
              size="md"
              icon={Tags}
              onClick={onOpenPrices}
            >
              {t("luchikey.pricing.viewPrices")}
            </PillButton>
          )}
          {!balanceDisabled && (
            <p className="min-w-0 flex-[1_1_180px] text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
              {t("luchikey.wallet.rechargeHint")}
            </p>
          )}
        </div>
        <RedeemBox />
      </div>
      <BalanceBreakdown className="basis-full" />
      <AutoCreditBanner className="basis-full" />
      <LotteryRechargeHint source="redeem" className="basis-full" />
    </div>
  );
}

/** 钱包页信用额自动抵扣提示条：仅当账号开启自动抵扣或仍有待抵扣欠款时展示 */
function AutoCreditBanner({ className }: { className?: string }) {
  const { t, i18n } = useTranslation();
  const signedIn = useRelaySignedIn();
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const query = useQuery({
    queryKey: ["luchikey-relay", "billing", "auto-credit", "summary"],
    queryFn: () => fetchAutoCredit(),
    enabled: signedIn,
    staleTime: 60_000,
    retry: false,
  });
  const data = query.data;
  if (!data || (!data.enabled && data.outstanding <= 0)) return null;
  const hasOutstanding = data.outstanding > 0;
  return (
    <>
      <div
        role="status"
        data-testid="lk-auto-credit-banner"
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-[16px] px-4 py-2.5 text-[12.5px] leading-[18px]",
          hasOutstanding
            ? "bg-[var(--lk-status-warn-bg)] text-[var(--lk-status-warn-fg)]"
            : "bg-[var(--lk-fill)] text-[var(--lk-ink-2)]",
          className,
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2 font-medium">
          {hasOutstanding ? (
            <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
          ) : (
            <Info aria-hidden="true" className="h-4 w-4 shrink-0" />
          )}
          <span className="lk-num min-w-0">
            {hasOutstanding
              ? t("luchikey.walletMoney.autoCredit.outstanding", {
                  amount: formatUsd(data.outstanding, i18n.language),
                })
              : t("luchikey.walletMoney.autoCredit.enabledOnly")}
          </span>
        </span>
        <PillButton
          size="sm"
          variant="outline"
          icon={ScrollText}
          onClick={() => setLedgerOpen(true)}
        >
          {t("luchikey.walletMoney.autoCredit.viewLedger")}
        </PillButton>
      </div>
      <BillingLedgerDialog
        open={ledgerOpen}
        onOpenChange={setLedgerOpen}
        initialTab="autoCredit"
      />
    </>
  );
}

/**
 * 余额取不到时卡下面的一行：有上次的数据就说是什么时候的（卡上有「断网」图标）；
 * 一次都没取到就说原因，给「重试」。正常时什么都不显示。
 */
function BalanceProblem() {
  const { t, i18n } = useTranslation();
  const { data, error, isError, isFetching, dataUpdatedAt, refetch } =
    useRelayDashboard();
  if (!isError) return null;

  if (data) {
    return (
      // 读屏已经在卡片里读到这句（MemberCard 的 stale），这里只给眼睛看，免得念两遍
      <p
        aria-hidden="true"
        className="px-1 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]"
      >
        {t("luchikey.home.staleData", {
          time: new Date(dataUpdatedAt).toLocaleTimeString(i18n.language),
        })}
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-1">
      <p className="min-w-0 flex-[1_1_200px] text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
        {t("luchikey.home.loadFailed", { error: relayErrorMessage(t, error) })}
      </p>
      <PillButton
        variant="muted"
        icon={RefreshCw}
        loading={isFetching}
        onClick={() => void refetch()}
      >
        {t("luchikey.home.retry")}
      </PillButton>
    </div>
  );
}

/**
 * 没登录：钱包栏里已经有一张未登录的会员卡和登录按钮，这里不再画第二张，只放一块和抽奖页一样的面板：
 * 一句「登录后查看余额、充值和兑换码」和登录按钮。充值、兑换码、订单要登录才有，不显示。
 */
export function SignedOutWalletHero() {
  const { t } = useTranslation();
  const { openLogin } = useRelayAccountActions();
  return (
    <div className="lk-row flex flex-col items-center gap-3 px-6 py-10 text-center">
      <RoundBadge icon={Wallet} tone="navy" size={44} />
      <p className="m-0 text-[13px] leading-5 text-[var(--lk-ink-2)]">
        {t("luchikey.walletBreakdown.signedOut")}
      </p>
      <PillButton icon={LogIn} onClick={openLogin}>
        {t("luchikey.walletBreakdown.signIn")}
      </PillButton>
    </div>
  );
}
