import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Crown } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { usePublicSettings } from "../../account/queries";
import { useSubscriptions } from "../../account/subscriptionQueries";
import { usePaymentCenter } from "../payment/PaymentCenter";
import { SubscriptionCheckoutDialog } from "./SubscriptionCheckoutDialog";
import { SubscriptionItem } from "./SubscriptionItem";

export function SubscriptionSection() {
  const { t } = useTranslation();
  const settings = usePublicSettings();
  const subs = useSubscriptions();
  const paymentCenter = usePaymentCenter();
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [targetGroupId, setTargetGroupId] = useState<number | null>(null);

  if (!settings.data?.subscriptionEnabled) return null;

  const list = subs.data ?? [];
  const paymentEnabled = settings.data?.paymentEnabled !== false;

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
          <Crown
            className="h-4 w-4 text-[var(--lk-accent)]"
            aria-hidden="true"
          />
          <div>
            <h2 className="m-0 text-[15px] font-bold text-[var(--lk-ink-1)]">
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

      {subs.isLoading && list.length === 0 ? (
        <div className="lk-row h-24 animate-pulse rounded-[22px] bg-[var(--lk-surface-2)]" />
      ) : list.length === 0 ? (
        <div className="lk-row rounded-[22px] p-4">
          <div className="text-[13.5px] font-bold text-[var(--lk-ink-1)]">
            {t("luchikey.subscriptions.emptyTitle")}
          </div>
          <p className="m-0 mt-0.5 text-[12px] text-[var(--lk-ink-3)]">
            {t("luchikey.subscriptions.emptyHint")}
          </p>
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
