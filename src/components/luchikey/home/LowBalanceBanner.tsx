import { useTranslation } from "react-i18next";
import { CircleAlert, Gift, Wallet, X } from "lucide-react";
import { IconCircleButton, PillButton } from "@/components/luchikey/kit";
import type { GlobalPage } from "@/lib/navigation";
import { formatUsd } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { usePaymentCenter } from "../wallet/payment/PaymentCenter";
import { useTopUpState } from "../wallet/payment/useTopUpState";
import { requestRedeemFocus } from "../wallet/redeemIntent";
import { useOnboardingProgress } from "./onboarding";
import {
  useLowBalance,
  useLowBalanceDismissal,
  type LowBalanceAlert,
} from "./useLowBalance";

interface LowBalanceBannerProps {
  onNavigate: (page: GlobalPage) => void;
}

export interface LowBalanceBannerState {
  alert: LowBalanceAlert | null;
  start: boolean;
  visible: boolean;
  dismiss: () => void;
}

export function useLowBalanceBannerState(): LowBalanceBannerState {
  const alert = useLowBalance();
  const progress = useOnboardingProgress();
  const { dismissed, dismiss } = useLowBalanceDismissal(alert);
  const empty = alert?.level === "empty";
  const start = Boolean(empty && progress !== null && !progress.hasRequests);
  // 新手引导卡片正在展示时其 Step 1 已突出「充值或兑换余额」，让位给新手引导避免首屏重复 CTA
  const visible = Boolean(alert && !dismissed && !(start && progress?.visible));
  return { alert, start, visible, dismiss };
}

/** 正文按级别挑；关了充值的不劝「充值」，只说兑换码 */
function bodyKey(start: boolean, empty: boolean, canTopUp: boolean): string {
  if (start) {
    return canTopUp
      ? "luchikey.balanceAlert.startBody"
      : "luchikey.balanceAlert.startBodyRedeemOnly";
  }
  if (empty) {
    return canTopUp
      ? "luchikey.balanceAlert.emptyBody"
      : "luchikey.balanceAlert.emptyBodyRedeemOnly";
  }
  return canTopUp
    ? "luchikey.balanceAlert.lowBody"
    : "luchikey.balanceAlert.lowBodyRedeemOnly";
}

export function LowBalanceBannerView({
  alert,
  start,
  onDismiss,
  onNavigate,
}: {
  alert: LowBalanceAlert;
  start: boolean;
  onDismiss: () => void;
  onNavigate: (page: GlobalPage) => void;
}) {
  const { t, i18n } = useTranslation();
  const payment = usePaymentCenter();
  // 网关关了充值：只给「兑换码」这一个出口
  const canTopUp = useTopUpState() === "available";
  const empty = alert.level === "empty";
  const locale = i18n.language;
  const values = {
    balance: formatUsd(alert.balance, locale),
    threshold: formatUsd(alert.threshold, locale),
  };
  const openRedeem = () => {
    requestRedeemFocus();
    onNavigate("lkWallet");
  };
  const Icon = start ? Wallet : CircleAlert;

  return (
    <div
      role={!start && empty ? "alert" : "status"}
      data-testid="lk-low-balance-banner"
      data-level={alert.level}
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[20px] py-2.5 pe-2.5 ps-4",
        start
          ? "bg-[var(--lk-fill)]"
          : empty
            ? "bg-[var(--lk-danger-bg)]"
            : "bg-[var(--lk-status-warn-bg)]",
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "lk-icon h-[18px] w-[18px] shrink-0",
          start
            ? "text-[var(--lk-ink-2)]"
            : empty
              ? "text-[var(--lk-danger-fg)]"
              : "text-[var(--lk-status-warn-fg)]",
        )}
      />
      <p className="m-0 min-w-0 flex-[1_1_240px] text-[13px] leading-5 text-[var(--lk-ink-1)]">
        <strong className="font-extrabold">
          {t(
            start
              ? "luchikey.balanceAlert.startTitle"
              : empty
                ? "luchikey.balanceAlert.emptyTitle"
                : "luchikey.balanceAlert.lowTitle",
          )}
        </strong>
        <span className="ms-1.5 text-[var(--lk-ink-2)]">
          {t(bodyKey(start, empty, canTopUp), values)}
        </span>
      </p>
      <div className="flex shrink-0 items-center gap-1.5">
        {canTopUp && (
          <PillButton
            size="sm"
            icon={Wallet}
            onClick={() => payment.openTopUp()}
          >
            {t("luchikey.balanceAlert.topUp")}
          </PillButton>
        )}
        <PillButton
          size="sm"
          variant={canTopUp ? "outline" : "primary"}
          icon={Gift}
          onClick={openRedeem}
        >
          {t("luchikey.balanceAlert.redeem")}
        </PillButton>
        <IconCircleButton
          aria-label={t("luchikey.balanceAlert.dismiss")}
          icon={X}
          variant="ghost"
          size={32}
          onClick={onDismiss}
        />
      </div>
    </div>
  );
}

/**
 * 首页顶上的余额提醒（登录后才挂）：低于提醒金额是琥珀色「余额不足」，0 或欠费是红色「余额已用完」。
 * 给「去充值」「兑换码」两个出口（网关关了充值时只给兑换码）；「×」关掉后同一余额不再提醒，余额一变（充值、花掉）重新出来。
 * 提醒金额来自账号资料（用户自己设的），和钱包栏的会员卡共用同一个查询。
 */
export function LowBalanceBanner({ onNavigate }: LowBalanceBannerProps) {
  const { alert, start, visible, dismiss } = useLowBalanceBannerState();
  if (!visible || !alert) return null;
  return (
    <LowBalanceBannerView
      alert={alert}
      start={start}
      onDismiss={dismiss}
      onNavigate={onNavigate}
    />
  );
}
