import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Crown, FileText, RotateCw } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
  SegmentedSwitch,
  StatusPill,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  newIdempotencyKey,
  paymentApi,
  type CreatedOrder,
  type PayMethod,
  type SubscriptionPlan,
} from "@/lib/api/relayPayment";
import { formatUsd } from "@/lib/luchikey/format";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";
import {
  currencyDigits,
  feeRange,
  formatPayAmount,
  formatRate,
  isCardMethod,
  isUidTransferMethod,
  normalizeCurrency,
  orderMethods,
  quotePaymentFee,
  roundAmount,
} from "@/lib/luchikey/payment";
import {
  clearOrderAttempt,
  readOrderAttempt,
  rememberPayment,
  saveOrderAttempt,
} from "@/lib/luchikey/paymentStore";
import {
  canRenewSubscription,
  effectiveSubscriptionStatus,
} from "@/lib/luchikey/subscription";
import { scheduleSubscriptionWatch } from "@/lib/luchikey/subscriptionWatch";
import { useOpenRelayConsole } from "../../useOpenRelayConsole";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import {
  relayQueryKeys,
  retryTransient,
  usePublicSettings,
} from "../../account/queries";
import { useSubscriptions } from "../../account/subscriptionQueries";
import { openInvoicesPage } from "../../invoices/invoiceIntent";
import { MethodBadge } from "../payment/MethodBadge";
import {
  createOrderErrorText,
  isPaymentSwitchReason,
  methodLabel,
  methodsByName,
  paymentErrorText,
} from "../payment/paymentText";
import {
  refreshIfPaymentSwitched,
  useOnPaymentReopen,
} from "../payment/paymentSwitches";
import { useTopUpState } from "../payment/useTopUpState";
import {
  afterFailure,
  nextAttempt,
  type OrderAttempt,
} from "../payment/orderAttempt";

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
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const { status, signedIn, reportError } = useRelayAccount();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const openConsole = useOpenRelayConsole();
  const invoiceEnabled = usePublicSettings().data?.invoiceEnabled === true;
  const subs = useSubscriptions();
  const checkout = useQuery({
    queryKey: relayQueryKeys.paymentCheckout,
    queryFn: () => paymentApi.checkoutInfo(),
    enabled: open && signedIn,
    staleTime: 60_000,
    retry: retryTransient,
  });

  const plans: SubscriptionPlan[] = useMemo(
    () => checkout.data?.plans ?? [],
    [checkout.data?.plans],
  );
  const methodsMap = useMemo(
    () =>
      checkout.data
        ? methodsByName(checkout.data)
        : new Map<string, PayMethod>(),
    [checkout.data],
  );
  const methodKeys = useMemo(() => {
    const raw = Array.from(methodsMap.entries())
      .filter(([, m]) => m.available !== false)
      .map(([k]) => k);
    return orderMethods(raw);
  }, [methodsMap]);

  const [selectedPlanId, setSelectedPlanId] = useState<number | null>(null);
  const [renewalMode, setRenewalMode] = useState<"extend" | "restart">(
    "extend",
  );
  const [selectedMethod, setSelectedMethod] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  /** 上一次下单（断网、超时后原样重试沿用同一个幂等键，不会建两单） */
  const attemptRef = useRef<OrderAttempt | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 上一次下单是不是被支付开关拒的（重新开放后那条原因就过时了） */
  const [switchRefused, setSwitchRefused] = useState(false);
  // 网关关了在线支付（订阅单也会被拒，比如刚被拒过一次、开关已经刷新）：只说原因，
  // 「去支付」不让点。只关余额直充时网关照常接订阅单，所以只看 paymentOff。
  const paymentOff = useTopUpState() === "paymentOff";
  // 关了又开：被拒的那条原因过时了，清掉，免得和能点的「去支付」矛盾
  useOnPaymentReopen(paymentOff, () => {
    if (!switchRefused) return;
    setSwitchRefused(false);
    setError(null);
  });

  useEffect(() => {
    if (!open) return;
    setSelectedPlanId(null);
    setRenewalMode("extend");
    setSelectedMethod(null);
    setError(null);
    setSwitchRefused(false);
  }, [open, initialGroupId]);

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

  const preferredMethod =
    methodKeys.find((key) => !isCardMethod(key)) ?? methodKeys[0] ?? null;
  const effectiveMethod =
    selectedMethod && methodKeys.includes(selectedMethod)
      ? selectedMethod
      : preferredMethod;
  const cardMethod = effectiveMethod ? isCardMethod(effectiveMethod) : false;
  const uidMethod = effectiveMethod
    ? isUidTransferMethod(effectiveMethod)
    : false;
  const activeGroupIds = useMemo(
    () =>
      new Set(
        (subs.data ?? [])
          .filter((s) => effectiveSubscriptionStatus(s) === "active")
          .map((s) => s.groupId),
      ),
    [subs.data],
  );

  const preview = useMemo(() => {
    if (!effectivePlan) return null;
    const planCurrency = normalizeCurrency(effectivePlan.currency);
    const methodInfo = effectiveMethod
      ? methodsMap.get(effectiveMethod)
      : undefined;
    const methodCurrency = methodInfo
      ? normalizeCurrency(methodInfo.currency)
      : planCurrency;
    const usdToCnyRate = checkout.data?.subscriptionUsdToCnyRate ?? 0;
    const crossCurrency = planCurrency !== methodCurrency;
    const fxApplied =
      planCurrency === "USD" && methodCurrency === "CNY" && usdToCnyRate > 0;
    const fxUnavailable = crossCurrency && !fxApplied && !cardMethod;
    // 跨币种且没有可用汇率时保留原标价币种，绝不把 $20 直接当 ¥20.00 显示或比限额
    const payCurrency = fxApplied ? "CNY" : planCurrency;
    const digits = currencyDigits(payCurrency);
    const basePay = fxApplied
      ? roundAmount(effectivePlan.price * usdToCnyRate, digits)
      : effectivePlan.price;
    const rates =
      !cardMethod && methodInfo
        ? feeRange(methodInfo, checkout.data?.globalFeeRate ?? 0)
        : { min: 0, max: 0 };
    const low = quotePaymentFee(basePay, rates.min, digits);
    const high = quotePaymentFee(basePay, rates.max, digits);
    const money = (amount: number) =>
      formatPayAmount(amount, payCurrency, locale);
    const rangeText = (min: number, max: number) =>
      min === max ? money(min) : `${money(min)} – ${money(max)}`;
    return {
      fxApplied,
      fxUnavailable,
      usdToCnyRate,
      planCurrency,
      methodCurrency,
      payCurrency,
      totalMin: low.total,
      totalMax: high.total,
      baseText: money(basePay),
      feeMax: rates.max,
      feeText: rangeText(low.fee, high.fee),
      totalText: rangeText(low.total, high.total),
    };
  }, [
    effectivePlan,
    effectiveMethod,
    methodsMap,
    checkout.data?.subscriptionUsdToCnyRate,
    checkout.data?.globalFeeRate,
    cardMethod,
    locale,
  ]);

  const limitProblem = useMemo(() => {
    if (!preview || cardMethod || preview.fxUnavailable || !effectiveMethod) {
      return null;
    }
    const methodInfo = methodsMap.get(effectiveMethod);
    if (!methodInfo) return null;
    if (
      Number.isFinite(methodInfo.singleMin) &&
      methodInfo.singleMin > 0 &&
      preview.totalMax < methodInfo.singleMin
    ) {
      return t("luchikey.pay.methodTooLow", {
        min: formatPayAmount(methodInfo.singleMin, preview.payCurrency, locale),
      });
    }
    if (
      Number.isFinite(methodInfo.singleMax) &&
      methodInfo.singleMax > 0 &&
      preview.totalMin > methodInfo.singleMax
    ) {
      return t("luchikey.pay.methodTooHigh", {
        max: formatPayAmount(methodInfo.singleMax, preview.payCurrency, locale),
      });
    }
    return null;
  }, [preview, cardMethod, effectiveMethod, methodsMap, locale, t]);

  const fxProblem =
    preview?.fxUnavailable && !cardMethod
      ? t("luchikey.subscriptions.errors.fxUnavailable", {
          planCurrency: preview.planCurrency,
          methodCurrency: preview.methodCurrency,
          defaultValue: `当前支付方式（${preview.methodCurrency}）与套餐币种（${preview.planCurrency}）不一致且汇率不可用，请更换支付方式或稍后重试。`,
        })
      : null;

  const shownError = paymentOff
    ? t("luchikey.pay.paymentDisabled")
    : (error ?? fxProblem ?? limitProblem);

  const hasExistingSub = useMemo(() => {
    if (!effectivePlan) return false;
    if (subs.data !== undefined) {
      return subs.data.some(
        (s) => s.groupId === effectivePlan.groupId && canRenewSubscription(s),
      );
    }
    return Boolean(initialGroupId && effectivePlan.groupId === initialGroupId);
  }, [effectivePlan, subs.data, initialGroupId]);

  const handleOpenChange = (next: boolean) => {
    if (!next && (submitting || submittingRef.current)) return;
    onOpenChange(next);
  };

  const submit = async () => {
    if (
      !effectivePlan ||
      !effectiveMethod ||
      paymentOff ||
      fxProblem ||
      limitProblem ||
      submittingRef.current ||
      submitting
    ) {
      return;
    }
    if (cardMethod) {
      scheduleSubscriptionWatch(queryClient);
      onOpenChange(false);
      void openConsole("purchase");
      return;
    }
    setError(null);
    setSwitchRefused(false);
    submittingRef.current = true;
    setSubmitting(true);
    const target = captureProfileTarget(queryClient);
    const mode = hasExistingSub ? renewalMode : "extend";
    // 套餐、价格、方式、续费方式任何一个变了就是另一次下单，换新键
    const userId = status?.user?.id;
    const fingerprint = [
      "sub",
      effectivePlan.id,
      effectivePlan.price,
      effectiveMethod,
      mode,
    ].join("|");
    const previous =
      attemptRef.current ??
      (userId !== undefined ? readOrderAttempt(userId, "subscription") : null);
    const attempt = nextAttempt(previous, fingerprint, newIdempotencyKey);
    attemptRef.current = attempt;
    if (userId !== undefined) {
      saveOrderAttempt({
        userId,
        scope: "subscription",
        fingerprint: attempt.fingerprint,
        key: attempt.key,
        retryable: true,
      });
    }
    try {
      const order = await paymentApi.createSubscription({
        planId: effectivePlan.id,
        price: effectivePlan.price,
        paymentType: effectiveMethod,
        renewalMode: mode,
        idempotencyKey: attempt.key,
        relayBaseUrl: status?.effectiveOrigin ?? status?.host,
      });
      attemptRef.current = null;
      if (userId !== undefined) clearOrderAttempt(userId, "subscription");
      if (!isSameSessionTarget(queryClient, target)) {
        return;
      }
      rememberPayment(order, Date.now(), userId);
      scheduleSubscriptionWatch(queryClient);
      if (!mountedRef.current) {
        return;
      }
      onOpenChange(false);
      onOrderCreated(order);
    } catch (err) {
      const next = afterFailure(attempt, err);
      attemptRef.current = next;
      if (userId !== undefined) {
        if (next.retryable) {
          saveOrderAttempt({
            userId,
            scope: "subscription",
            fingerprint: next.fingerprint,
            key: next.key,
            retryable: true,
          });
        } else {
          clearOrderAttempt(userId, "subscription");
        }
      }
      if (!isSameSessionTarget(queryClient, target)) return;
      // 网关说在线支付关了（订阅单也会被拒）：刷新开关，各处「续费」「开通订阅」跟着收起
      refreshIfPaymentSwitched(queryClient, err);
      if (!mountedRef.current) return;
      setError(createOrderErrorText(t, err));
      setSwitchRefused(isPaymentSwitchReason(err));
      reportError(err);
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className={NARROW_DIALOG_CLASS}>
        <DialogHeading
          icon={Crown}
          title={t("luchikey.subscriptions.dialogTitle")}
          description={t("luchikey.subscriptions.dialogDesc")}
        />
        <div className="flex max-h-[min(60vh,460px)] flex-col gap-4 overflow-y-auto px-7 py-3">
          {checkout.isLoading ? (
            <div className="h-32 rounded-2xl bg-[var(--lk-fill)] motion-safe:animate-pulse" />
          ) : checkout.isError ? (
            <FormErrorAlert>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {t("luchikey.subscriptions.errors.checkoutLoadFailed", {
                    error: paymentErrorText(t, checkout.error),
                  })}
                </span>
                <PillButton
                  size="sm"
                  variant="outline"
                  icon={RotateCw}
                  loading={checkout.isFetching}
                  onClick={() => void checkout.refetch()}
                >
                  {t("luchikey.subscriptions.retry")}
                </PillButton>
              </div>
            </FormErrorAlert>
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
                  const isSubscribed = activeGroupIds.has(plan.groupId);
                  const priceLabel = formatPayAmount(
                    plan.price,
                    plan.currency,
                    locale,
                  );
                  const hasOriginalPrice =
                    plan.originalPrice !== null &&
                    plan.originalPrice > plan.price;
                  const limitChips = [
                    plan.dailyLimitUsd && plan.dailyLimitUsd > 0
                      ? t("luchikey.subscriptions.limitDaily", {
                          amount: formatUsd(plan.dailyLimitUsd, locale),
                        })
                      : null,
                    plan.weeklyLimitUsd && plan.weeklyLimitUsd > 0
                      ? t("luchikey.subscriptions.limitWeekly", {
                          amount: formatUsd(plan.weeklyLimitUsd, locale),
                        })
                      : null,
                    plan.monthlyLimitUsd && plan.monthlyLimitUsd > 0
                      ? t("luchikey.subscriptions.limitMonthly", {
                          amount: formatUsd(plan.monthlyLimitUsd, locale),
                        })
                      : null,
                  ].filter((chip): chip is string => Boolean(chip));
                  return (
                    <button
                      key={plan.id}
                      type="button"
                      disabled={submitting}
                      aria-pressed={active}
                      onClick={() => {
                        setSelectedPlanId(plan.id);
                        setError(null);
                      }}
                      className={`lk-choice rounded-2xl border p-3 text-left motion-safe:transition-colors ${
                        active
                          ? "border-[var(--lk-link)] bg-[var(--lk-selected)]"
                          : "border-[var(--lk-line)] bg-[var(--lk-page)] hover:border-[var(--lk-line-strong)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="truncate text-[14px] font-bold text-[var(--lk-ink-1)]">
                            {plan.productName || plan.name}
                          </span>
                          {isSubscribed && (
                            <StatusPill tone="ok" size="sm" dot={false}>
                              {t("luchikey.subscriptions.subscribedBadge")}
                            </StatusPill>
                          )}
                        </div>
                        <div className="lk-num flex shrink-0 items-baseline gap-1.5">
                          {hasOriginalPrice && plan.originalPrice !== null && (
                            <span className="text-[12px] text-[var(--lk-ink-3)] line-through">
                              {formatPayAmount(
                                plan.originalPrice,
                                plan.currency,
                                locale,
                              )}
                            </span>
                          )}
                          <span className="text-[14px] font-extrabold text-[var(--lk-link)]">
                            {priceLabel}
                          </span>
                        </div>
                      </div>
                      <div className="lk-num mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-[var(--lk-ink-3)]">
                        <span>
                          {plan.groupName} ·{" "}
                          {t("luchikey.pricing.rateBadge", {
                            rate: formatMultiplier(plan.rateMultiplier),
                          })}{" "}
                          ·{" "}
                          {t("luchikey.subscriptions.effectiveDays", {
                            n: plan.effectiveDays,
                          })}
                        </span>
                        {plan.peakRateEnabled &&
                          plan.peakStart &&
                          plan.peakEnd && (
                            <StatusPill tone="warn" size="sm" dot={false}>
                              {t("luchikey.subscriptions.peakRateBadge", {
                                rate: formatMultiplier(plan.peakRateMultiplier),
                                start: plan.peakStart,
                                end: plan.peakEnd,
                              })}
                            </StatusPill>
                          )}
                      </div>
                      {plan.description.trim() && (
                        <p className="m-0 mt-1 text-[12px] leading-[17px] text-[var(--lk-ink-2)]">
                          {plan.description.trim()}
                        </p>
                      )}
                      {(limitChips.length > 0 ||
                        plan.supportedModelScopes.length > 0) && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {limitChips.map((chip) => (
                            <span
                              key={chip}
                              className="lk-num rounded-full bg-[var(--lk-fill)] px-2 py-0.5 text-[11px] font-medium text-[var(--lk-ink-2)]"
                            >
                              {chip}
                            </span>
                          ))}
                          {plan.supportedModelScopes.map((scope) => (
                            <span
                              key={scope}
                              className="rounded-full bg-[var(--lk-fill)] px-2 py-0.5 text-[11px] font-medium text-[var(--lk-ink-3)]"
                            >
                              {scope}
                            </span>
                          ))}
                        </div>
                      )}
                      {plan.features.length > 0 && (
                        <ul className="m-0 mt-1.5 flex list-disc flex-col gap-0.5 ps-4 text-[11.5px] leading-4 text-[var(--lk-ink-2)]">
                          {plan.features.slice(0, 4).map((feature) => (
                            <li key={feature}>{feature}</li>
                          ))}
                        </ul>
                      )}
                    </button>
                  );
                })}
              </div>

              {hasExistingSub && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-semibold text-[var(--lk-ink-2)]">
                    {t("luchikey.subscriptions.renewalLabel")}
                  </span>
                  <SegmentedSwitch
                    ariaLabel={t("luchikey.subscriptions.renewalLabel")}
                    value={renewalMode}
                    disabled={submitting}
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
                  <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                    {t(
                      renewalMode === "restart"
                        ? "luchikey.subscriptions.modeRestartHint"
                        : "luchikey.subscriptions.modeExtendHint",
                    )}
                  </p>
                </div>
              )}

              {methodKeys.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {methodKeys.map((key: string) => {
                    const info = methodsMap.get(key);
                    const selected = effectiveMethod === key;
                    const rates = info
                      ? feeRange(info, checkout.data?.globalFeeRate ?? 0)
                      : { min: 0, max: 0 };
                    const feeSuffix =
                      !isCardMethod(key) && rates.max > 0
                        ? ` (${formatRate(rates.max)}%)`
                        : "";
                    return (
                      <PillButton
                        key={key}
                        size="sm"
                        disabled={submitting}
                        aria-pressed={selected}
                        variant={selected ? "primary" : "outline"}
                        className="lk-choice"
                        onClick={() => {
                          setSelectedMethod(key);
                          setError(null);
                        }}
                      >
                        <MethodBadge method={key} size={20} />
                        <span>
                          {methodLabel(t, key, info?.displayName)}
                          {feeSuffix}
                        </span>
                      </PillButton>
                    );
                  })}
                </div>
              ) : (
                <FormErrorAlert>
                  {t("luchikey.subscriptions.errors.noMethods")}
                </FormErrorAlert>
              )}
              {preview &&
                (preview.fxApplied || preview.feeMax > 0) &&
                !cardMethod && (
                  <dl className="lk-panel m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 px-4 py-2.5 text-[12px]">
                    {preview.fxApplied && (
                      <div className="contents">
                        <dt className="text-[var(--lk-ink-3)]">
                          {t("luchikey.subscriptions.fxRate")}
                        </dt>
                        <dd className="lk-num m-0 text-end font-semibold text-[var(--lk-ink-2)]">
                          {t("luchikey.subscriptions.fxRateValue", {
                            rate: preview.usdToCnyRate,
                          })}{" "}
                          · {preview.baseText}
                        </dd>
                      </div>
                    )}
                    {preview.feeMax > 0 && (
                      <div className="contents">
                        <dt className="text-[var(--lk-ink-3)]">
                          {t("luchikey.pay.fee")}
                        </dt>
                        <dd className="lk-num m-0 text-end font-semibold text-[var(--lk-ink-2)]">
                          {preview.feeText}
                        </dd>
                      </div>
                    )}
                    <div className="contents">
                      <dt className="font-semibold text-[var(--lk-ink-2)]">
                        {t("luchikey.pay.total")}
                      </dt>
                      <dd className="lk-num m-0 text-end font-extrabold text-[var(--lk-ink-1)]">
                        {preview.totalText}
                      </dd>
                    </div>
                  </dl>
                )}
              {cardMethod && (
                <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
                  {t("luchikey.subscriptions.cardMethodRedirect")}
                </p>
              )}
              {uidMethod && (
                <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
                  {t("luchikey.subscriptions.uidTransferNote")}
                </p>
              )}
              {invoiceEnabled && (
                <div className="flex justify-center pt-1">
                  <PillButton
                    size="sm"
                    variant="link"
                    icon={FileText}
                    className="h-auto p-0 text-[12px]"
                    onClick={() => {
                      handleOpenChange(false);
                      openInvoicesPage({ source: "gateway" });
                    }}
                  >
                    {t("luchikey.subscriptions.invoiceEntry")}
                  </PillButton>
                </div>
              )}
            </>
          )}

          {shownError && <FormErrorAlert>{shownError}</FormErrorAlert>}
        </div>

        <DialogActions>
          <PillButton
            variant="muted"
            disabled={submitting}
            onClick={() => handleOpenChange(false)}
          >
            {t("common.cancel")}
          </PillButton>
          <PillButton
            disabled={
              !effectivePlan ||
              !effectiveMethod ||
              paymentOff ||
              Boolean(fxProblem) ||
              Boolean(limitProblem)
            }
            loading={submitting}
            onClick={() => void submit()}
          >
            {cardMethod
              ? t("luchikey.pay.payInBrowser")
              : effectivePlan
                ? t("luchikey.subscriptions.submitOrder", {
                    amount:
                      preview?.totalText ??
                      formatPayAmount(
                        effectivePlan.price,
                        effectivePlan.currency,
                        locale,
                      ),
                  })
                : t("luchikey.subscriptions.buyPlanAction")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
