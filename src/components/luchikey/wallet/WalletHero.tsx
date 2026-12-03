import { useTranslation } from "react-i18next";
import { CircleDollarSign, Info, LogIn, RefreshCw, Tags } from "lucide-react";
import {
  MemberCard,
  MemberCardMeter,
  PillButton,
  maskEmail,
} from "@/components/luchikey/kit";
import { formatUsd } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { primarySubscriptionMeter } from "@/lib/luchikey/subscription";
import { cn } from "@/lib/utils";
import { usePaymentCenter } from "./payment/PaymentCenter";
import { useTopUpState } from "./payment/useTopUpState";
import { bonusText } from "../account/bonusText";
import { staleText } from "../account/staleText";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useRelayDashboard } from "../account/queries";
import { useSubscriptions } from "../account/subscriptionQueries";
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

/** 已登录：大会员卡（余额、签到赠送、主订阅进度、打码的账号）+ 充值 + 兑换码 */
export function WalletHero({
  onOpenPrices,
}: { onOpenPrices?: () => void } = {}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { status } = useRelayAccount();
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
          bonus={data ? bonusText(t, data, locale) : undefined}
          account={maskEmail(status?.user?.email ?? "")}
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
    </div>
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
 * 没登录：一张没登录的大会员卡，卡上就是「登录后查看余额和 Key」和登录按钮；旁边一段说明。
 * 充值、兑换码、订单要登录才有，不显示。
 */
export function SignedOutWalletHero() {
  const { t } = useTranslation();
  const { openLogin } = useRelayAccount();
  return (
    <div className="flex flex-wrap items-center gap-5">
      <div className={CARD_COLUMN_CLASS}>
        <MemberCard
          variant="large"
          signedIn={false}
          balance=""
          signedOutText={t("luchikey.home.signedOutTitle")}
        >
          {/* 卡面两种主题下颜色不变，按钮跟着用不变的白纸 + 卡面藏青 */}
          <PillButton
            variant="white"
            icon={LogIn}
            className="bg-[var(--lk-paper)] text-[var(--lk-card-from)] hover:bg-[var(--lk-card-ink-label)]"
            onClick={openLogin}
          >
            {t("luchikey.home.signIn")}
          </PillButton>
        </MemberCard>
      </div>
      <div className={ACTION_COLUMN_CLASS}>
        <p className="text-[13.5px] leading-[21px] text-[var(--lk-ink-2)]">
          {t("luchikey.home.signedOutBody")}
        </p>
      </div>
    </div>
  );
}
