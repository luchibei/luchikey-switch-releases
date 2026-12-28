import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Gift, LogIn, TriangleAlert, Wallet } from "lucide-react";
import { PillButton, RoundBadge } from "@/components/luchikey/kit";
import type { RelayError } from "@/lib/api/relayAccount";
import type { RelaySubscription } from "@/lib/api/relaySubscriptions";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  daysUntilExpiry,
  effectiveSubscriptionStatus,
  subscriptionWindowProgress,
} from "@/lib/luchikey/subscription";
import { useTopUpState } from "../wallet/payment/useTopUpState";
import { requestRedeemFocus } from "../wallet/redeemIntent";

/** 账号被停用（网关按登录失效处理）：横幅要说真实原因，不说「登录已过期」 */
const ACCOUNT_DISABLED_REASONS: ReadonlySet<string> = new Set([
  "USER_NOT_ACTIVE",
  "USER_INACTIVE",
]);

interface ExpiredNoticeProps {
  /** 登录是因为什么失效的 */
  error: RelayError | null;
  onSignIn: () => void;
}

/** 用着用着登录失效了：琥珀色横幅 +「重新登录」。工具切换不受影响，所以不挡住页面。 */
export function ExpiredNotice({ error, onSignIn }: ExpiredNoticeProps) {
  const { t } = useTranslation();
  const message =
    error?.reason && ACCOUNT_DISABLED_REASONS.has(error.reason)
      ? relayErrorMessage(t, error)
      : t("luchikey.home.expiredBanner");
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[20px] bg-[var(--lk-status-warn-bg)] py-2.5 pe-2.5 ps-4"
    >
      <TriangleAlert
        aria-hidden="true"
        className="lk-icon h-[18px] w-[18px] shrink-0 text-[var(--lk-status-warn-fg)]"
      />
      <p className="m-0 min-w-0 flex-[1_1_240px] text-[13px] font-semibold leading-5 text-[var(--lk-ink-1)]">
        {message}
      </p>
      <PillButton icon={LogIn} onClick={onSignIn}>
        {t("luchikey.home.reSignIn")}
      </PillButton>
    </div>
  );
}

const SIGNED_OUT_HEADING_ID = "lk-home-signed-out";

/** 没登录：说明登录后能做什么 + 藏青「登录」。工具切换不登录也能用，下面的「我的工具」照常显示。 */
export function SignedOutCard({ onSignIn }: { onSignIn: () => void }) {
  const { t } = useTranslation();
  return (
    <section
      aria-labelledby={SIGNED_OUT_HEADING_ID}
      className="lk-panel flex flex-wrap items-center gap-x-4 gap-y-3 p-[18px]"
    >
      <RoundBadge icon={Wallet} tone="blue" size={44} />
      <div className="min-w-0 flex-[1_1_240px]">
        <h2
          id={SIGNED_OUT_HEADING_ID}
          className="m-0 text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]"
        >
          {t("luchikey.home.signedOutTitle")}
        </h2>
        <p className="m-0 mt-1 text-[13px] leading-5 text-[var(--lk-ink-3)]">
          {t("luchikey.home.signedOutBody")}
        </p>
      </div>
      <PillButton size="lg" icon={LogIn} onClick={onSignIn}>
        {t("luchikey.home.signIn")}
      </PillButton>
    </section>
  );
}

export interface SubscriptionNotice {
  id: number;
  groupId: number;
  kind: "exhausted" | "expiring";
  text: string;
}

/**
 * 到期提醒的文案；关了在线支付时不劝续费，改说可以用兑换码续期。daysUntilExpiry 把 24 小时
 * 以内算作 0（24 小时内到期），再往后和网关一样向上取整（至少 2），所以没有「1 天后」。
 */
function expiringText(
  t: TFunction,
  group: string,
  days: number,
  viaRedeem: boolean,
): string {
  const key = days === 0 ? "homeNoticeExpiringToday" : "homeNoticeExpiring";
  const fallback =
    days === 0
      ? viaRedeem
        ? `${group} 将在 24 小时内到期，可使用兑换码续期`
        : `${group} 将在 24 小时内到期，记得及时续费`
      : undefined;
  return t(`luchikey.subscriptions.${key}${viaRedeem ? "Redeem" : ""}`, {
    group,
    n: days,
    ...(fallback ? { defaultValue: fallback } : {}),
  });
}

/** 有效订阅里要提醒的：当前周期额度用尽（优先），或 7 天内到期 */
export function collectSubscriptionNotices(
  t: TFunction,
  subscriptions: readonly RelaySubscription[],
  viaRedeem: boolean,
): SubscriptionNotice[] {
  const notices = subscriptions.flatMap<SubscriptionNotice>((sub) => {
    if (effectiveSubscriptionStatus(sub) !== "active") return [];
    const group = sub.group?.name ?? `#${sub.groupId}`;
    const windows = subscriptionWindowProgress(sub);
    if (windows.some((w) => w.limitUsd !== null && w.percent >= 100)) {
      return [
        {
          id: sub.id,
          groupId: sub.groupId,
          kind: "exhausted",
          text: t("luchikey.subscriptions.homeNoticeExhausted", { group }),
        },
      ];
    }
    const days = daysUntilExpiry(sub.expiresAt);
    if (days === null || days < 0 || days > 7) return [];
    return [
      {
        id: sub.id,
        groupId: sub.groupId,
        kind: "expiring",
        text: expiringText(t, group, days, viaRedeem),
      },
    ];
  });
  return notices.sort((a, b) =>
    a.kind === b.kind ? 0 : a.kind === "exhausted" ? -1 : 1,
  );
}

export function SubscriptionNoticeBanner({
  notice,
  viaRedeem,
  onOpenWallet,
  onRenewGroup,
}: {
  notice: SubscriptionNotice;
  viaRedeem: boolean;
  onOpenWallet: () => void;
  onRenewGroup?: (groupId: number) => void;
}) {
  const { t } = useTranslation();
  const openRedeem = () => {
    requestRedeemFocus();
    onOpenWallet();
  };
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[20px] bg-[var(--lk-status-warn-bg)] py-2.5 pe-2.5 ps-4"
    >
      <TriangleAlert
        aria-hidden="true"
        className="lk-icon h-[18px] w-[18px] shrink-0 text-[var(--lk-status-warn-fg)]"
      />
      <p className="m-0 min-w-0 flex-[1_1_240px] text-[13px] font-semibold leading-5 text-[var(--lk-ink-1)]">
        {notice.text}
      </p>
      {notice.kind === "exhausted" ? (
        <PillButton size="sm" onClick={onOpenWallet}>
          {t("luchikey.subscriptions.viewAction", {
            defaultValue: "查看订阅",
          })}
        </PillButton>
      ) : viaRedeem ? (
        <PillButton size="sm" icon={Gift} onClick={openRedeem}>
          {t("luchikey.subscriptions.redeemAction")}
        </PillButton>
      ) : (
        <PillButton
          size="sm"
          onClick={() => {
            if (onRenewGroup) {
              onRenewGroup(notice.groupId);
            } else {
              onOpenWallet();
            }
          }}
        >
          {t("luchikey.subscriptions.renewAction")}
        </PillButton>
      )}
    </div>
  );
}

/**
 * 首页订阅异常提醒：仅对有效订阅提示“当前周期额度用尽”或“7 天内即将到期”。
 * 网关关了在线支付时续费付不了：按钮换成「兑换码」（订阅兑换码能续期），文案也不劝续费；
 * 只关余额直充时还能买订阅，照常给「续费」。
 */
export function SubscriptionNotices({
  subscriptions,
  onOpenWallet,
  onRenewGroup,
}: {
  subscriptions: readonly RelaySubscription[];
  onOpenWallet: () => void;
  onRenewGroup?: (groupId: number) => void;
}) {
  const { t } = useTranslation();
  const viaRedeem = useTopUpState() === "paymentOff";
  const notices = collectSubscriptionNotices(t, subscriptions, viaRedeem);
  if (notices.length === 0) return null;

  return (
    <div
      data-testid="lk-home-subscription-notices"
      className="flex flex-col gap-2"
    >
      {notices.map((notice) => (
        <SubscriptionNoticeBanner
          key={notice.id}
          notice={notice}
          viaRedeem={viaRedeem}
          onOpenWallet={onOpenWallet}
          onRenewGroup={onRenewGroup}
        />
      ))}
    </div>
  );
}
