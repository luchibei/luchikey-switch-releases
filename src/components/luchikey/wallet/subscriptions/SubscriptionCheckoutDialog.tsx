import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Crown } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  paymentApi,
  type CreatedOrder,
  type SubscriptionPlan,
} from "@/lib/api/relayPayment";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";
import { orderMethods } from "@/lib/luchikey/payment";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useQuery } from "@tanstack/react-query";
import { relayQueryKeys, retryTransient } from "../../account/queries";

export function SubscriptionCheckoutDialog({
  open,
  initialGroupId,
  onOpenChange,
  onOrderCreated,
}: {
  open: boolean;
  initialGroupId?: number | null;
  onOpenChange: (open: boolean) => void;
  onOrderCreated: (order: CreatedOrder) => void;
}) {
  const { t } = useTranslation();
  const checkout = useQuery({
    queryKey: relayQueryKeys.paymentCheckout,
    queryFn: () => paymentApi.checkoutInfo(),
    enabled: open,
    staleTime: 60_000,
    retry: retryTransient,
  });

  const plans: SubscriptionPlan[] = useMemo(
    () => checkout.data?.plans ?? [],
    [checkout.data?.plans],
  );
  const methodKeys = useMemo(() => {
    const raw = Object.entries(checkout.data?.methods ?? {})
      .filter(([, m]) => m.available !== false)
      .map(([k]) => k);
    return orderMethods(raw);
  }, [checkout.data?.methods]);

  const [selectedPlanId, setSelectedPlanId] = useState<number | null>(null);
  const [renewalMode, setRenewalMode] = useState<"extend" | "restart">(
    "extend",
  );
  const [selectedMethod, setSelectedMethod] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectivePlan = useMemo(() => {
    if (selectedPlanId !== null) {
      const hit = plans.find((p) => p.id === selectedPlanId);
      if (hit) return hit;
    }
    if (initialGroupId) {
      const hit = plans.find((p) => p.groupId === initialGroupId);
      if (hit) return hit;
    }
    return plans[0] ?? null;
  }, [plans, selectedPlanId, initialGroupId]);

  const effectiveMethod =
    selectedMethod && methodKeys.includes(selectedMethod)
      ? selectedMethod
      : (methodKeys[0] ?? null);

  const submit = async () => {
    if (!effectivePlan || !effectiveMethod || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const order = await paymentApi.createSubscription({
        planId: effectivePlan.id,
        price: effectivePlan.price,
        paymentType: effectiveMethod,
        renewalMode,
      });
      onOpenChange(false);
      onOrderCreated(order);
    } catch (err) {
      setError(relayErrorMessage(t, err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={NARROW_DIALOG_CLASS}>
        <DialogHeading
          icon={Crown}
          title={t("luchikey.subscriptions.dialogTitle")}
          description={t("luchikey.subscriptions.dialogDesc")}
        />
        <div className="flex max-h-[min(60vh,460px)] flex-col gap-4 overflow-y-auto px-7 py-3">
          {checkout.isLoading ? (
            <div className="h-32 animate-pulse rounded-2xl bg-[var(--lk-surface-2)]" />
          ) : plans.length === 0 ? (
            <p className="m-0 text-[13px] text-[var(--lk-ink-3)]">
              {t("luchikey.subscriptions.errors.noPlans")}
            </p>
          ) : (
            <>
              <div className="flex flex-col gap-2">
                <span className="text-[12px] font-semibold text-[var(--lk-ink-2)]">
                  {t("luchikey.subscriptions.planLabel")}
                </span>
                {plans.map((plan) => {
                  const active = effectivePlan?.id === plan.id;
                  return (
                    <button
                      key={plan.id}
                      type="button"
                      onClick={() => setSelectedPlanId(plan.id)}
                      className={`rounded-2xl border p-3 text-left transition-colors ${
                        active
                          ? "border-[var(--lk-accent)] bg-[var(--lk-selected)]"
                          : "border-[var(--lk-line)] bg-[var(--lk-surface-1)] hover:border-[var(--lk-line-strong)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[14px] font-bold text-[var(--lk-ink-1)]">
                          {plan.productName || plan.name}
                        </span>
                        <span className="text-[14px] font-extrabold text-[var(--lk-accent)]">
                          ¥{plan.price}
                        </span>
                      </div>
                      <div className="mt-1 text-[12px] text-[var(--lk-ink-3)]">
                        {plan.groupName} ·{" "}
                        {formatMultiplier(plan.rateMultiplier)}× ·{" "}
                        {plan.effectiveDays}d
                      </div>
                    </button>
                  );
                })}
              </div>

              {initialGroupId && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-semibold text-[var(--lk-ink-2)]">
                    {t("luchikey.subscriptions.renewalLabel")}
                  </span>
                  <SegmentedSwitch
                    ariaLabel={t("luchikey.subscriptions.renewalLabel")}
                    value={renewalMode}
                    onChange={(v) => setRenewalMode(v as "extend" | "restart")}
                    options={[
                      {
                        value: "extend",
                        label: t("luchikey.subscriptions.modeExtend"),
                      },
                      {
                        value: "restart",
                        label: t("luchikey.subscriptions.modeRestart"),
                      },
                    ]}
                  />
                </div>
              )}

              {methodKeys.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {methodKeys.map((key: string) => {
                    const info = checkout.data?.methods[key];
                    const selected = effectiveMethod === key;
                    return (
                      <PillButton
                        key={key}
                        size="sm"
                        variant={selected ? "primary" : "outline"}
                        onClick={() => setSelectedMethod(key)}
                      >
                        {info?.displayName || key}
                      </PillButton>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {error && <FormErrorAlert>{error}</FormErrorAlert>}
        </div>

        <DialogActions>
          <PillButton variant="muted" onClick={() => onOpenChange(false)}>
            {t("common.cancel", { defaultValue: "取消" })}
          </PillButton>
          <PillButton
            disabled={!effectivePlan || !effectiveMethod}
            loading={submitting}
            onClick={() => void submit()}
          >
            {effectivePlan
              ? t("luchikey.subscriptions.submitOrder", {
                  amount: `¥${effectivePlan.price}`,
                })
              : t("luchikey.subscriptions.buyPlanAction")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
