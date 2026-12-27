import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Crown, RotateCw, WifiOff } from "lucide-react";
import { FormErrorAlert, PillButton } from "@/components/luchikey/kit";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { subscribeWindowFocus } from "@/lib/windowActivity";
import { staleText } from "../../account/staleText";
import {
  relayQueryKeys,
  usePublicSettings,
  useRelaySignedIn,
} from "../../account/queries";
import { useSubscriptions } from "../../account/subscriptionQueries";
import { usePaymentCenter } from "../payment/PaymentCenter";
import { SubscriptionCheckoutDialog } from "./SubscriptionCheckoutDialog";
import { SubscriptionItem } from "./SubscriptionItem";

import { createPayloadIntent } from "../../pageIntent";
import { navigateInApp } from "../../appNavigation";

const renewGroupIntent = createPayloadIntent<number>();

/** 从首页订阅到期提醒直达钱包页并打开对应分组的续费弹窗 */
export function requestRenewSubscription(groupId: number): void {
  if (!Number.isFinite(groupId) || groupId <= 0) return;
  renewGroupIntent.request(groupId);
  navigateInApp("lkWallet");
}

const FOCUS_REFETCH_THROTTLE_MS = 15_000;

export function SubscriptionSection() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const signedIn = useRelaySignedIn();
  const settings = usePublicSettings();
  const subs = useSubscriptions();
  const paymentCenter = usePaymentCenter();
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [targetGroupId, setTargetGroupId] = useState<number | null>(null);
  const subscriptionEnabled = Boolean(settings.data?.subscriptionEnabled);
  const paymentEnabled = settings.data?.paymentEnabled !== false;
  const lastFocusRefreshRef = useRef(0);

  useEffect(() => {
    if (!signedIn || !subscriptionEnabled) return;
    lastFocusRefreshRef.current = Date.now();
    return subscribeWindowFocus(() => {
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < FOCUS_REFETCH_THROTTLE_MS) return;
      lastFocusRefreshRef.current = now;
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.subscriptions,
      });
    });
  }, [queryClient, signedIn, subscriptionEnabled]);

  useEffect(() => {
    if (!signedIn || !subscriptionEnabled || !paymentEnabled) return;
    const applyIntent = () => {
      const gid = renewGroupIntent.take();
      if (typeof gid === "number" && gid > 0) {
        setTargetGroupId(gid);
        setCheckoutOpen(true);
      }
    };
    applyIntent();
    return renewGroupIntent.subscribe(applyIntent);
  }, [signedIn, subscriptionEnabled, paymentEnabled]);

  if (!subscriptionEnabled) return null;

  const list = subs.data ?? [];
  const stale =
    subs.isError && list.length > 0
      ? staleText(t, subs, i18n.language)
      : undefined;

  const openCheckout = (groupId: number | null) => {
    setTargetGroupId(groupId);
    setCheckoutOpen(true);
  };

  return (
    <section
      data-testid="lk-subscriptions-section"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Crown className="h-4 w-4 text-[var(--lk-link)]" aria-hidden="true" />
          <div>
            <h2 className="m-0 text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]">
              {t("luchikey.subscriptions.sectionTitle")}
            </h2>
            <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.subscriptions.sectionSubtitle")}
            </p>
          </div>
        </div>
        {paymentEnabled && (
          <PillButton
            size="sm"
            variant="outline"
            onClick={() => openCheckout(null)}
          >
            {t("luchikey.subscriptions.buyPlanAction")}
          </PillButton>
        )}
      </div>

      {stale && (
        <div
          role="alert"
          className="lk-row flex flex-wrap items-center gap-3 px-4 py-2.5"
        >
          <WifiOff
            aria-hidden="true"
            className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-status-warn-fg)]"
          />
          <p className="m-0 min-w-0 flex-1 text-[12.5px] text-[var(--lk-ink-2)]">
            {stale}
          </p>
          <PillButton
            size="sm"
            variant="outline"
            icon={RotateCw}
            loading={subs.isFetching}
            onClick={() => void subs.refetch()}
          >
            {t("luchikey.subscriptions.retry")}
          </PillButton>
        </div>
      )}

      {subs.isLoading && list.length === 0 ? (
        <div className="lk-row h-24 rounded-[22px] bg-[var(--lk-fill)] motion-safe:animate-pulse" />
      ) : subs.isError && list.length === 0 ? (
        <FormErrorAlert>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {t("luchikey.subscriptions.errors.loadFailed", {
                error: relayErrorMessage(t, subs.error),
              })}
            </span>
            <PillButton
              size="sm"
              variant="outline"
              icon={RotateCw}
              loading={subs.isFetching}
              onClick={() => void subs.refetch()}
            >
              {t("luchikey.subscriptions.retry")}
            </PillButton>
          </div>
        </FormErrorAlert>
      ) : list.length === 0 ? (
        <div className="lk-row flex flex-wrap items-center justify-between gap-3 rounded-[22px] p-4">
          <div className="min-w-0 flex-1">
            <div className="text-[13.5px] font-bold text-[var(--lk-ink-1)]">
              {t("luchikey.subscriptions.emptyTitle")}
            </div>
            <p className="m-0 mt-0.5 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.subscriptions.emptyHint")}
            </p>
          </div>
          {paymentEnabled && (
            <PillButton size="sm" onClick={() => openCheckout(null)}>
              {t("luchikey.subscriptions.buyPlanAction")}
            </PillButton>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {list.map((sub) => (
            <SubscriptionItem
              key={sub.id}
              subscription={sub}
              onRenew={
                paymentEnabled
                  ? (item) => openCheckout(item.groupId)
                  : undefined
              }
            />
          ))}
        </div>
      )}

      <SubscriptionCheckoutDialog
        open={checkoutOpen}
        initialGroupId={targetGroupId}
        onOpenChange={setCheckoutOpen}
        onOrderCreated={(order) => {
          paymentCenter.resumeOrder?.(order);
        }}
      />
    </section>
  );
}
