import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, RefreshCw } from "lucide-react";
import {
  PillButton,
  StatusPill,
  type StatusTone,
} from "@/components/luchikey/kit";
import type { RelaySubscription } from "@/lib/api/relaySubscriptions";
import { formatDate } from "@/lib/luchikey/format";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";
import { formatPlatformName } from "@/lib/luchikey/relay";
import {
  canRenewSubscription,
  daysUntilExpiry,
  effectiveSubscriptionStatus,
} from "@/lib/luchikey/subscription";
import { navigateInApp } from "../../appNavigation";
import { requestCreateKey } from "../../keys/createKeyIntent";
import { SubscriptionBars } from "./SubscriptionBars";

const STATUS_TONE: Record<string, StatusTone> = {
  active: "ok",
  expired: "off",
  suspended: "exhausted",
  revoked: "off",
};

function statusLabel(t: (k: string) => string, status: string): string {
  switch (status) {
    case "active":
      return t("luchikey.subscriptions.statusActive");
    case "expired":
      return t("luchikey.subscriptions.statusExpired");
    case "suspended":
      return t("luchikey.subscriptions.statusSuspended");
    case "revoked":
      return t("luchikey.subscriptions.statusRevoked");
    default:
      return status;
  }
}

export function SubscriptionItem({
  subscription,
  onRenew,
}: {
  subscription: RelaySubscription;
  onRenew?: (sub: RelaySubscription) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    let timer: number | null = null;
    const tick = () => {
      if (!document.hidden) setNowMs(Date.now());
    };
    const start = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = window.setInterval(tick, 60_000);
    };
    const onVisibility = () => {
      if (!document.hidden) {
        setNowMs(Date.now());
        start();
      } else if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timer !== null) window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  const days = daysUntilExpiry(subscription.expiresAt, nowMs);
  const effStatus = effectiveSubscriptionStatus(subscription, nowMs);
  const canRenew = canRenewSubscription(subscription) && Boolean(onRenew);
  const isRebuy = effStatus === "expired" || effStatus === "revoked";
  const group = subscription.group;
  const showPeakBadge = Boolean(
    group?.peakRateEnabled && group.peakStart && group.peakEnd,
  );

  return (
    <article
      data-testid={`lk-subscription-${subscription.id}`}
      className="lk-row flex flex-col gap-3 rounded-[22px] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="m-0 truncate text-[14.5px] font-bold text-[var(--lk-ink-1)]">
            {group?.name || `#${subscription.groupId}`}
          </h3>
          <StatusPill tone={STATUS_TONE[effStatus] ?? "warn"}>
            {statusLabel(t, effStatus)}
          </StatusPill>
          {group?.platform && (
            <StatusPill tone="off">
              {formatPlatformName(group.platform, t)}
            </StatusPill>
          )}
          {group && group.rateMultiplier > 0 && (
            <StatusPill tone="info" size="sm" dot={false}>
              {t("luchikey.pricing.rateBadge", {
                rate: formatMultiplier(group.rateMultiplier),
              })}
            </StatusPill>
          )}
          {showPeakBadge && group && (
            <StatusPill tone="warn" size="sm" dot={false}>
              {t("luchikey.subscriptions.peakRateBadge", {
                rate: formatMultiplier(group.peakRateMultiplier ?? 1),
                start: group.peakStart,
                end: group.peakEnd,
              })}
            </StatusPill>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {subscription.expiresAt && (
            <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
              {days === 0
                ? t("luchikey.subscriptions.expiresWithin24h", {
                    defaultValue: "24 小时内到期",
                  })
                : days !== null && days > 0
                  ? t("luchikey.subscriptions.daysLeft", { n: days })
                  : t("luchikey.subscriptions.expiresAt", {
                      date: formatDate(subscription.expiresAt, locale),
                    })}
            </span>
          )}
          {effStatus === "active" && (
            <PillButton
              size="sm"
              variant="outline"
              icon={KeyRound}
              onClick={() => {
                requestCreateKey({ groupId: subscription.groupId });
                navigateInApp("lkKeys");
              }}
            >
              {t("luchikey.subscriptions.createKeyAction")}
            </PillButton>
          )}
          {canRenew && (
            <PillButton
              size="sm"
              variant="soft"
              icon={RefreshCw}
              onClick={() => onRenew?.(subscription)}
            >
              {t(
                isRebuy
                  ? "luchikey.subscriptions.rebuyAction"
                  : "luchikey.subscriptions.renewAction",
              )}
            </PillButton>
          )}
        </div>
      </div>

      {group?.description?.trim() && (
        <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-2)]">
          {group.description.trim()}
        </p>
      )}

      <SubscriptionBars subscription={subscription} nowMs={nowMs} />
    </article>
  );
}
