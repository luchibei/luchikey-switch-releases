import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { CircleAlert, CloudOff, LogIn, TriangleAlert } from "lucide-react";
import {
  MemberCard,
  MemberCardMeter,
  keyToneForPlatform,
  maskEmail,
  type KeyTone,
} from "@/components/luchikey/kit";
import { HoverTip } from "@/components/ui/hover-tip";
import type { MemberCardAlert } from "@/components/luchikey/kit/MemberCardParts";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import { formatUsd } from "@/lib/luchikey/format";
import { primarySubscriptionMeter } from "@/lib/luchikey/subscription";
import { bonusText } from "../account/bonusText";
import { staleText } from "../account/staleText";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useRelayDashboard, useRelayKeys } from "../account/queries";
import { useSubscriptions } from "../account/subscriptionQueries";
import { useBonusClock } from "../account/useBonusClock";
import { useFrozenBalance } from "../account/useFrozenBalance";
import {
  useOnboardingProgress,
  type OnboardingProgress,
} from "../home/onboarding";
import { useLowBalance, type LowBalanceAlert } from "../home/useLowBalance";
import { useShellRail } from "./rail";
import { cardSubline } from "./walletCardText";

/** 余额还没取到（或取不到）时卡上的占位 */
const NO_BALANCE = "—";
/** 会员卡后面露出几张 Key 卡边 */
const MAX_PEEK_KEYS = 2;

/** 卡后面露出的 Key 卡边：账号里的前两把 Key，按分组平台上色 */
function peekTonesOf(keys: readonly RelayApiKey[] | undefined): KeyTone[] {
  return (keys ?? [])
    .slice(0, MAX_PEEK_KEYS)
    .map((key) => keyToneForPlatform(key.group?.platform));
}

/** 余额不足的提示：会员卡上的小胶囊（文字、颜色） */
function cardAlertOf(
  alert: LowBalanceAlert | null,
  progress: OnboardingProgress | null,
  t: TFunction,
): MemberCardAlert | undefined {
  if (!alert) return undefined;
  if (alert.level === "empty") {
    if (progress !== null && !progress.hasRequests) {
      return { label: t("luchikey.balanceAlert.chipStart"), tone: "neutral" };
    }
    return { label: t("luchikey.balanceAlert.chipEmpty"), tone: "danger" };
  }
  return { label: t("luchikey.balanceAlert.chipLow"), tone: "warn" };
}

interface WalletCardProps {
  onOpenWallet: () => void;
}

interface RailCardProps {
  /** 读屏名字、悬停提示 */
  label: string;
  /** 小卡下面的一行：余额（没登录时是「登录」） */
  caption: string;
  /** 余额是上次取到的：后面画「断网」小图标 */
  stale?: boolean;
  /** 余额不足 / 用完：余额前面画一个小圆点 */
  alertTone?: MemberCardAlert["tone"];
  onClick: () => void;
}

/** 图标轨里的会员卡：一张小卡（渐变 + 金色芯片），下面一行余额；点了去钱包（没登录时去登录） */
function RailCard({
  label,
  caption,
  stale = false,
  alertTone,
  onClick,
}: RailCardProps) {
  return (
    <HoverTip content={label} side="right" disableHoverableContent>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className="group flex w-full flex-col items-center gap-1 rounded-[14px] py-1"
      >
        <span
          aria-hidden="true"
          className="lk-rail-card lk-shadow-card relative flex h-[38px] w-[56px] items-start justify-end overflow-hidden rounded-[10px] p-[7px] motion-safe:transition-transform motion-safe:group-hover:-translate-y-px"
        >
          <span className="lk-rail-chip h-[11px] w-[15px] rounded-[3px]" />
        </span>
        <span className="flex max-w-full items-center gap-0.5 text-[var(--lk-ink-1)]">
          {alertTone === "danger" && (
            <CircleAlert
              aria-hidden="true"
              data-lk-rail-alert="danger"
              className="lk-icon me-0.5 h-3 w-3 shrink-0 text-[var(--lk-danger-fg)]"
            />
          )}
          {alertTone === "warn" && (
            <TriangleAlert
              aria-hidden="true"
              data-lk-rail-alert="warn"
              className="lk-icon me-0.5 h-3 w-3 shrink-0 text-[var(--lk-status-warn-fg)]"
            />
          )}
          <span className="lk-num truncate text-[11.5px] font-extrabold leading-[14px]">
            {caption}
          </span>
          {stale && (
            <CloudOff
              aria-hidden="true"
              className="lk-icon h-3 w-3 shrink-0 text-[var(--lk-ink-3)]"
            />
          )}
        </span>
      </button>
    </HoverTip>
  );
}

/**
 * 钱包栏顶上的会员卡：可用余额、签到赠送、打码的账号，后面露出 Key 卡边；点了去钱包。
 * 没登录时卡上是「登录后显示余额」和一个登录按钮。
 */
export function WalletCard({ onOpenWallet }: WalletCardProps) {
  const { t, i18n } = useTranslation();
  const { signedIn, status, openLogin } = useRelayAccount();
  // 会员卡常驻在左侧钱包栏，作为全局唯一的 dashboard 定时轮询拥有者
  const dashboard = useRelayDashboard({ poll: true });
  const keys = useRelayKeys();
  const subscriptions = useSubscriptions({ poll: true });
  const rail = useShellRail();
  const cardAlert = cardAlertOf(useLowBalance(), useOnboardingProgress(), t);
  const stats = dashboard.data;
  const bonusNowMs = useBonusClock(stats);
  const frozen = useFrozenBalance({ poll: true });
  const subMeter = subscriptions.data
    ? primarySubscriptionMeter(subscriptions.data)
    : null;

  if (!signedIn && rail) {
    return (
      <RailCard
        label={t("luchikey.kit.signedOutBalance")}
        caption={t("luchikey.nav.signIn")}
        onClick={openLogin}
      />
    );
  }
  if (!signedIn) {
    return (
      <MemberCard variant="pane" signedIn={false} balance={NO_BALANCE}>
        {/* 卡里放不下 36px 高的按钮（紧凑时只有 28）：用上下各 4px 的透明伪元素把点击区域补够 */}
        <button
          type="button"
          onClick={openLogin}
          className="relative inline-flex h-[var(--lk-pane-signin-h,32px)] items-center gap-1.5 rounded-full bg-[var(--lk-paper)] pe-3.5 ps-3 text-[12.5px] font-bold text-[var(--lk-card-from)] before:absolute before:inset-x-0 before:-inset-y-1 hover:opacity-90 motion-safe:transition-opacity"
        >
          <LogIn aria-hidden="true" className="lk-icon h-3.5 w-3.5" />
          {t("luchikey.nav.signIn")}
        </button>
      </MemberCard>
    );
  }

  const locale = i18n.language;
  const balance = stats
    ? formatUsd(stats.availableBalance, locale)
    : NO_BALANCE;
  const stale = staleText(t, dashboard, locale);
  const hasFrozen = frozen !== null && frozen >= 0.000001;
  const baseLabel = hasFrozen
    ? t("luchikey.shell.walletCardFrozen", {
        balance,
        frozen: formatUsd(frozen, locale),
      })
    : t("luchikey.nav.walletCard", { balance });
  // 按钮的名字盖过卡上的字：余额不足与主订阅余量要写进名字里才读得到
  const subLabel = subMeter
    ? `${t("luchikey.subscriptions.memberMeterLabel", {
        group: subMeter.groupName,
      })} ${t("luchikey.subscriptions.memberMeterLeft", {
        percent: subMeter.remainingPercent,
      })}`
    : null;
  const label = [baseLabel, cardAlert?.label, subLabel]
    .filter(Boolean)
    .join(" ");
  if (rail) {
    return (
      <RailCard
        label={stale ? `${label} ${stale}` : label}
        caption={balance}
        stale={Boolean(stale)}
        alertTone={cardAlert?.tone}
        onClick={onOpenWallet}
      />
    );
  }
  return (
    <MemberCard
      variant="pane"
      signedIn
      balance={balance}
      bonus={
        stats
          ? cardSubline(t, {
              frozen,
              bonusLine: bonusText(t, stats, locale, "card", bonusNowMs),
              locale,
            })
          : undefined
      }
      meter={
        subMeter ? (
          <MemberCardMeter
            percent={subMeter.usedPercent}
            label={t("luchikey.subscriptions.memberMeterLabel", {
              group: subMeter.groupName,
            })}
            hint={t("luchikey.subscriptions.memberMeterLeft", {
              percent: subMeter.remainingPercent,
            })}
          />
        ) : undefined
      }
      account={maskEmail(status?.user?.email ?? "")}
      peekKeys={peekTonesOf(keys.data)}
      // 连不上时显示的是上次的余额：卡上有「断网」图标，读屏读出是什么时候的数据
      stale={stale}
      alert={cardAlert}
      ariaLabel={label}
      onClick={onOpenWallet}
    />
  );
}
