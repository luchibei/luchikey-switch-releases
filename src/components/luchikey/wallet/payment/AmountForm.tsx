import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ExternalLink, FileText, Info, ListOrdered } from "lucide-react";
import {
  DialogActions,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import type {
  CheckoutInfo,
  CreatedOrder,
  PayMethod,
} from "@/lib/api/relayPayment";
import { formatUsd } from "@/lib/luchikey/format";
import {
  amountProblem,
  currencyDigits,
  formatPayAmount,
  formatShortPayAmount,
  hasAmountPrecision,
  isBinanceMethod,
  isCardMethod,
  isUidTransferMethod,
  matchTier,
  normalizeCurrency,
  orderMethods,
  quoteTopUp,
  type BonusMode,
  type BonusTier,
  type TopUpQuote,
} from "@/lib/luchikey/payment";
import {
  methodIssue,
  payableRange,
  type MethodIssue,
} from "@/lib/luchikey/methodFit";
import { usePublicSettings } from "../../account/queries";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import { openInvoicesPage } from "../../invoices/invoiceIntent";
import { LotteryRechargeHint } from "../../lottery/LotteryRechargeHint";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";
import { useSupportCenter } from "../../support/SupportCenter";
import { useOpenRelayConsole } from "../../useOpenRelayConsole";
import { AmountField } from "./AmountField";
import { BonusNoticeCard } from "./BonusNoticeCard";
import { CouponPicker } from "./CouponPicker";
import {
  cardOnlyCurrencies,
  initialAmountForCoupon,
  initialMethodForCoupon,
} from "./couponPreselect";
import { readLastChoice } from "./lastChoice";
import { MethodPicker } from "./MethodPicker";
import { NoMethodsPanel } from "./NoMethodsPanel";
import { methodsByName } from "./paymentText";
import {
  useOnPaymentReopen,
  useRefreshOnPaymentSwitch,
} from "./paymentSwitches";
import { PendingTopUpBanner } from "./PendingTopUpBanner";
import { CouponQuotePanel, QuotePanel } from "./QuotePanel";
import { TopUpHeading } from "./TopUpHeading";
import { TopUpHelp } from "./TopUpHelp";
import { useAutoSwitchMethod } from "./useAutoSwitchMethod";
import { usePendingTopUp } from "./usePendingTopUp";
import { useTopUpCoupon } from "./useTopUpCoupon";
import { useTopUpState } from "./useTopUpState";
import { useTopUpSubmit } from "./useTopUpSubmit";

interface AmountFormProps {
  info: CheckoutInfo;
  /** 优惠模式（config 里取兜底；优先用 checkout-info 的 bonusMode） */
  configMode: BonusMode;
  /** 未完成订单过期兜底时长（分钟） */
  timeoutMinutes?: number;
  onCreated: (order: CreatedOrder) => void;
  onClose: () => void;
  onCreatingChange: (creating: boolean) => void;
  onOpenOrders: () => void;
  /** 从券卡「去使用」打开：预选这张券，方式和金额尽量配上它 */
  initialCoupon?: UserCoupon | null;
}

/** 充值返现活动（网关确认这个账号有资格时）：统一按一档赠送算，和网关下单时一样 */
function bonusTiers(info: CheckoutInfo): BonusTier[] {
  return info.campaign
    ? [
        {
          minAmount: 0,
          // 0.07 × 100 = 7.000000000000001：取到两位小数
          percent: Math.max(0, Math.round(info.campaign.rate * 10_000) / 100),
        },
      ]
    : info.bonusTiers;
}

/** 金额对这种方式行不行（渠道限额与全局上下限取交集；按这种方式含手续费的实付算） */
function amountProblemText(
  t: TFunction,
  amount: number,
  method: PayMethod,
  quote: TopUpQuote,
  locale: string,
  globalMin: number,
  globalMax: number,
): string | null {
  const issue = amountProblem(amount, method, quote, { globalMin, globalMax });
  if (!issue) return null;
  if (issue.kind === "precision") {
    return t("luchikey.pay.precision", { digits: issue.digits });
  }
  return issue.kind === "tooLow"
    ? t("luchikey.pay.methodTooLow", {
        min: formatPayAmount(issue.min, method.currency, locale),
      })
    : t("luchikey.pay.methodTooHigh", {
        max: formatPayAmount(issue.max, method.currency, locale),
      });
}

/** 上次的方式没了、现在不可用（或从没选过）：选第一个能在应用里付的 */
function useDefaultMethod(
  names: readonly string[],
  methods: ReadonlyMap<string, PayMethod>,
  initial: string | null,
) {
  const [method, setMethod] = useState<string | null>(initial);
  useEffect(() => {
    if (names.length === 0) return;
    const usable = (name: string) => methods.get(name)?.available !== false;
    if (method && names.includes(method) && usable(method)) return;
    const next =
      names.find((name) => usable(name) && !isCardMethod(name)) ??
      names.find(usable) ??
      null;
    if (next !== method) setMethod(next);
  }, [method, names, methods]);
  return [method, setMethod] as const;
}

/** 首次挂载时的方式和金额：上次的选择；从券卡进来时按这张券调整（只算一次） */
function useInitialChoice(
  initialCoupon: UserCoupon | null,
  names: readonly string[],
  methods: ReadonlyMap<string, PayMethod>,
) {
  const [initial] = useState(() => {
    const last = readLastChoice();
    const lastMethod = last?.method ?? null;
    const lastAmount = last?.amount ?? "";
    if (!initialCoupon) return { method: lastMethod, amount: lastAmount };
    const method = initialMethodForCoupon(
      initialCoupon,
      names,
      methods,
      lastMethod,
    );
    const currency = method ? (methods.get(method)?.currency ?? null) : null;
    return {
      method,
      amount: initialAmountForCoupon(initialCoupon, currency, lastAmount),
    };
  });
  return initial;
}

/**
 * 充值第一步：付款方式、金额、优惠券，下面是实付和到账的明细。用券时明细全按网关的试算，
 * 试算出来之前不让付（免得按旧数付）。
 */
export function AmountForm(props: AmountFormProps) {
  const { info, onClose, onOpenOrders } = props;
  const initialCoupon = props.initialCoupon ?? null;
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { watchRecharge } = useRelayAccount();
  const invoiceEnabled = usePublicSettings().data?.invoiceEnabled === true;
  const openConsole = useOpenRelayConsole();
  const support = useSupportCenter();
  const methods = useMemo(() => methodsByName(info), [info]);
  const names = useMemo(() => orderMethods([...methods.keys()]), [methods]);
  const initial = useInitialChoice(initialCoupon, names, methods);
  const [amountText, setAmountText] = useState(initial.amount);
  const [amountTouched, setAmountTouched] = useState(false);
  const [pendingDismissed, setPendingDismissed] = useState(false);
  const amountInputRef = useRef<HTMLInputElement>(null);
  const [method, setMethod] = useDefaultMethod(names, methods, initial.method);
  const order = useTopUpSubmit(props);
  const { creating } = order;
  const topUp = useTopUpState();
  const pendingTopUp = usePendingTopUp(props.timeoutMinutes ?? 30);
  // 结账信息说关了余额直充，或公开设置说关了在线支付 / 余额直充：都不让付，说明为什么
  const closed = info.balanceDisabled || topUp !== "available";
  const closedText =
    topUp === "paymentOff"
      ? t("luchikey.pay.paymentDisabled")
      : t("luchikey.pay.balanceDisabled");

  const bonusMode: BonusMode = info.bonusMode ?? props.configMode;
  const effectiveMode: BonusMode = info.campaign ? "bonus" : bonusMode;
  const tiers = useMemo(() => bonusTiers(info), [info]);

  const selected = method ? methods.get(method) : undefined;
  const currency = selected?.currency ?? "CNY";
  const amount = Number(amountText);
  const validAmount =
    amountText.trim() !== "" && Number.isFinite(amount) && amount > 0;
  const card = method ? isCardMethod(method) : false;
  const uidTransfer = method ? isUidTransferMethod(method) : false;
  const isBinance = method ? isBinanceMethod(method) : false;
  const quote =
    selected && validAmount
      ? quoteTopUp({
          amount,
          method: selected,
          methodName: method,
          tiers,
          multiplier: info.multiplier,
          mode: effectiveMode,
          globalFeeRate: info.globalFeeRate,
          rechargeFeeWaiverMin: info.rechargeFeeWaiverMin,
          usdtRechargeFeeWaiverMin: info.usdtRechargeFeeWaiverMin,
        })
      : null;
  const problem =
    selected && validAmount && quote
      ? amountProblemText(
          t,
          amount,
          selected,
          quote,
          locale,
          info.globalMin,
          info.globalMax,
        )
      : null;
  const baselineBonus = useMemo(() => {
    if (!validAmount) return 0;
    const tier = matchTier(tiers, amount);
    if (!tier || tier.percent <= 0) return 0;
    return (amount * tier.percent) / 100;
  }, [tiers, validAmount, amount]);
  const coupon = useTopUpCoupon({
    enabled: !closed && !card && !uidTransfer,
    amount: validAmount ? amount : null,
    method: card || uidTransfer ? null : method,
    currency,
    initialCoupon,
    baselineBonus,
  });

  const fitCtx = useMemo(
    () => ({
      tiers,
      multiplier: info.multiplier,
      mode: effectiveMode,
      globalFeeRate: info.globalFeeRate,
      globalMin: info.globalMin,
      globalMax: info.globalMax,
      rechargeFeeWaiverMin: info.rechargeFeeWaiverMin,
      usdtRechargeFeeWaiverMin: info.usdtRechargeFeeWaiverMin,
    }),
    [
      tiers,
      info.multiplier,
      effectiveMode,
      info.globalFeeRate,
      info.globalMin,
      info.globalMax,
      info.rechargeFeeWaiverMin,
      info.usdtRechargeFeeWaiverMin,
    ],
  );
  const issues = useMemo(() => {
    const map = new Map<string, MethodIssue | null>();
    for (const name of names) {
      const m = methods.get(name);
      if (m)
        map.set(name, methodIssue(validAmount ? amount : 0, m, fitCtx, name));
    }
    return map;
  }, [names, methods, validAmount, amount, fitCtx]);

  const { switched, markManualPick } = useAutoSwitchMethod({
    names,
    methods,
    method,
    amountText,
    amount,
    validAmount,
    issues,
    ctx: fitCtx,
    disabled: creating || closed || coupon.activeId !== null,
    onSwitch: (next) => {
      setMethod(next);
      order.setError(null);
    },
  });

  const noMethods = names.length === 0;
  const allUnavailable =
    names.length > 0 &&
    names.every((name) => methods.get(name)?.available === false);
  const targetCurrency = normalizeCurrency(currency);
  const nonCardAvailable = names.filter((name) => {
    const infoForMethod = methods.get(name);
    return (
      Boolean(infoForMethod) &&
      infoForMethod?.available !== false &&
      !isCardMethod(name) &&
      normalizeCurrency(infoForMethod?.currency) === targetCurrency
    );
  });
  const hasPrecisionIssue =
    Boolean(selected) && validAmount && !hasAmountPrecision(amount, currency);
  const allOverLimit =
    validAmount &&
    !hasPrecisionIssue &&
    nonCardAvailable.length > 0 &&
    nonCardAvailable.every((name) => {
      const issue = issues.get(name);
      return issue?.kind === "tooLow" || issue?.kind === "tooHigh";
    });
  const allOverLimitText = useMemo(() => {
    if (!allOverLimit) return null;
    const range = payableRange(names, methods, currency, {
      globalMin: info.globalMin,
      globalMax: info.globalMax,
    });
    const fmt = (v: number) => formatShortPayAmount(v, currency, locale);
    const rangeText =
      range.min > 0 && range.max > 0
        ? t("luchikey.pay.amountPlaceholderRange", {
            min: fmt(range.min),
            max: fmt(range.max),
          })
        : range.min > 0
          ? t("luchikey.pay.amountAtLeast", { min: fmt(range.min) })
          : range.max > 0
            ? t("luchikey.pay.amountAtMost", { max: fmt(range.max) })
            : "";
    return rangeText
      ? t("luchikey.pay.noMethodForAmount", { range: rangeText })
      : null;
  }, [
    allOverLimit,
    names,
    methods,
    currency,
    info.globalMin,
    info.globalMax,
    locale,
    t,
  ]);
  const cardOnly = useMemo(
    () => cardOnlyCurrencies(names, methods),
    [names, methods],
  );
  useRefreshOnPaymentSwitch({
    checkoutClosed: info.balanceDisabled,
    settingsOpen: topUp === "available",
    quoteError: coupon.quoteState.error,
  });
  // 关着时被拒的「没下成单：…关了」在重新开放后过时了：清掉，免得和能点的「去付款」矛盾
  useOnPaymentReopen(closed, order.clearSwitchRefusal);
  // 用券时等网关试算出来（或改了金额正在重算）才能付，按的就是显示的那个数；
  // 预选了券、券列表还在取或没取到时也先不让付（不然会悄悄按原价付）：
  // 仅当已选券币种匹配当前币种（或券列表尚未取回、币种未知）时阻塞付款，避免切换币种后旧币种券误锁
  const selectedCoupon =
    coupon.selectedId !== null
      ? (coupon.coupons.find((item) => item.id === coupon.selectedId) ?? null)
      : null;
  const selectedCouponMatchesCurrency =
    selectedCoupon === null ||
    !selectedCoupon.template.currency ||
    selectedCoupon.template.currency.trim().toUpperCase() ===
      currency.trim().toUpperCase();
  const couponLoading =
    !uidTransfer &&
    coupon.selectedId !== null &&
    selectedCouponMatchesCurrency &&
    (coupon.loading || coupon.loadFailed);
  const couponBlocks =
    !uidTransfer &&
    (couponLoading ||
      (coupon.activeId !== null &&
        validAmount &&
        (coupon.quote === null || coupon.quoteState.settling)));

  const submit = () => {
    if (creating || closed || !method || !selected) return;
    if (selected.available === false) return;
    if (card) {
      // 银行卡要在网页里填卡、做 3-D 验证：交给网页控制台，回来余额照样会刷新
      watchRecharge();
      onClose();
      void openConsole("purchase");
      return;
    }
    if (!validAmount || problem || allOverLimit) {
      setAmountTouched(true);
      amountInputRef.current?.focus();
      return;
    }
    if (couponBlocks) return;
    void order.submit({
      amount,
      amountText: amountText.trim(),
      method,
      couponId: uidTransfer ? null : coupon.activeId,
    });
  };

  const payLabel = card
    ? t("luchikey.pay.payInBrowser")
    : creating
      ? t("luchikey.pay.creating")
      : couponLoading
        ? t("luchikey.pay.pay")
        : coupon.activeId !== null
          ? coupon.quote
            ? t("luchikey.pay.payAmount", {
                amount: formatPayAmount(
                  coupon.quote.payAmount,
                  coupon.quote.currency,
                  locale,
                ),
              })
            : t("luchikey.pay.pay")
          : quote && !problem
            ? t("luchikey.pay.payAmount", {
                amount: formatPayAmount(
                  quote.total.max,
                  quote.currency,
                  locale,
                ),
              })
            : t("luchikey.pay.pay");

  const payDigits = currencyDigits(currency);
  const payFor =
    info.multiplier > 0 && currency !== "USD"
      ? (usd: number) =>
          formatPayAmount(
            Math.ceil(
              Math.max(0, (usd / info.multiplier) * 10 ** payDigits - 1e-9),
            ) /
              10 ** payDigits,
            currency,
            locale,
          )
      : undefined;

  return (
    <form
      className="flex min-h-0 flex-auto flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <TopUpHeading />
      <div className="flex min-h-0 flex-auto flex-col gap-4 overflow-y-auto px-7 py-3">
        {closed ? <FormErrorAlert>{closedText}</FormErrorAlert> : null}
        {pendingTopUp && !pendingDismissed && (
          <PendingTopUpBanner
            match={pendingTopUp}
            onResume={() => props.onCreated(pendingTopUp.latest.resume)}
            onDismiss={() => setPendingDismissed(true)}
            onOpenOrders={onOpenOrders}
          />
        )}
        {!closed && (info.multiplier > 0 || invoiceEnabled) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {info.multiplier > 0 ? (
              <span
                data-testid="lk-topup-rate-chip"
                className="lk-num inline-flex items-center rounded-full bg-[var(--lk-fill)] px-2.5 py-1 text-[11.5px] font-semibold leading-4 text-[var(--lk-ink-2)]"
              >
                {t("luchikey.walletMoney.payExtra.rateChip", {
                  unit: formatShortPayAmount(1, currency, locale),
                  usd: formatUsd(info.multiplier, locale),
                })}
              </span>
            ) : (
              <span />
            )}
            {invoiceEnabled && (
              <PillButton
                size="sm"
                variant="link"
                icon={FileText}
                className="h-auto p-0 text-[12px]"
                onClick={() => {
                  onClose();
                  openInvoicesPage({ source: "gateway" });
                }}
              >
                {t("luchikey.walletMoney.payExtra.invoiceShortcut")}
              </PillButton>
            )}
          </div>
        )}
        {!closed && info.bonusNotice?.trim() && (
          <BonusNoticeCard notice={info.bonusNotice.trim()} />
        )}
        {noMethods && !closed ? (
          <NoMethodsPanel />
        ) : (
          <>
            <MethodPicker
              names={names}
              methods={methods}
              method={method}
              globalFeeRate={info.globalFeeRate}
              rechargeFeeWaiverMin={info.rechargeFeeWaiverMin}
              usdtRechargeFeeWaiverMin={info.usdtRechargeFeeWaiverMin}
              amount={validAmount ? amount : null}
              issues={issues}
              disabled={creating}
              onChange={(next) => {
                markManualPick();
                setMethod(next);
                order.setError(null);
              }}
            />
            {switched && (
              <p
                role="status"
                className="m-0 flex items-start gap-1.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]"
              >
                <Info
                  aria-hidden="true"
                  className="lk-icon mt-px h-4 w-4 shrink-0 text-[var(--lk-ink-3)]"
                />
                <span>{t("luchikey.pay.switchedMethod", switched)}</span>
              </p>
            )}
            {allUnavailable && !closed && (
              <div className="flex flex-col gap-1.5">
                <FormErrorAlert>
                  {t("luchikey.pay.allUnavailable")}
                </FormErrorAlert>
                <ContactSupportLink
                  className="self-start"
                  topic={t("luchikey.pay.noMethodsTopic")}
                />
              </div>
            )}
            {!card && (
              <AmountField
                currency={currency}
                globalMin={info.globalMin}
                globalMax={info.globalMax}
                min={selected?.singleMin ?? 0}
                max={selected?.singleMax ?? 0}
                tiers={tiers}
                mode={effectiveMode}
                multiplier={info.multiplier}
                hasBonusNotice={Boolean(!closed && info.bonusNotice?.trim())}
                value={amountText}
                problem={
                  allOverLimit
                    ? null
                    : (problem ??
                      (amountTouched && !validAmount
                        ? t("luchikey.pay.needAmount")
                        : null))
                }
                disabled={creating}
                inputRef={amountInputRef}
                onChange={(next) => {
                  setAmountText(next);
                  setAmountTouched(false);
                  order.setError(null);
                }}
              />
            )}
            {!card && !uidTransfer && !closed && (
              <CouponPicker
                coupons={coupon.coupons}
                loading={coupon.loading}
                loadFailed={coupon.loadFailed}
                goneName={coupon.goneName}
                tierBonus={info.campaign !== null || info.bonusTiers.length > 0}
                cardOnlyCurrencies={cardOnly}
                onReload={coupon.reload}
                selectedId={coupon.selectedId}
                autoApplied={coupon.autoApplied}
                nextUnlock={coupon.nextUnlock}
                onApplyMinAmount={(minAmount) => {
                  setAmountText(String(minAmount));
                  setAmountTouched(false);
                  order.setError(null);
                }}
                onChange={(id) => {
                  coupon.select(id);
                  order.setError(null);
                }}
                amount={validAmount ? amount : null}
                currency={currency}
                disabled={creating}
                quote={coupon.quoteState}
              />
            )}
            {uidTransfer && !closed && (
              <div
                data-testid="lk-uid-method-hint"
                className="flex flex-col gap-1 rounded-[14px] bg-[var(--lk-fill)] px-3 py-2.5 text-[12px] leading-[17px] text-[var(--lk-ink-2)]"
              >
                <p className="m-0">
                  {t(
                    isBinance
                      ? "luchikey.walletMoney.uidPay.binanceHint"
                      : "luchikey.walletMoney.uidPay.okxHint",
                  )}
                </p>
                <p className="m-0 text-[11.5px] text-[var(--lk-ink-3)]">
                  {t("luchikey.coupons.picker.uidDisabled")}
                </p>
              </div>
            )}
            {!card && !uidTransfer && coupon.quote && (
              <CouponQuotePanel quote={coupon.quote} locale={locale} />
            )}
            {!card &&
              (uidTransfer || coupon.activeId === null) &&
              quote &&
              !problem && (
                <QuotePanel
                  quote={quote}
                  locale={locale}
                  multiplier={info.multiplier}
                />
              )}
          </>
        )}
        {/* 充值赠送抽奖（抽奖开着、有参与赠送的奖池时）；「查看奖池」先关掉这个对话框 */}
        {!closed && (
          <LotteryRechargeHint
            source="recharge"
            payFor={payFor}
            onBeforeOpen={onClose}
          />
        )}
        {card && (
          <p className="m-0 rounded-[14px] bg-[var(--lk-fill)] px-3 py-2.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
            {t("luchikey.pay.cardHint")}
          </p>
        )}
        <TopUpHelp helpText={info.helpText} helpImage={info.helpImage} />
        {/* 关着时顶上已经说了原因：下单被拒的那条（还带「联系客服」）不再重复 */}
        {!closed && (
          <FormProblems
            problem={card ? null : allOverLimitText}
            error={order.error}
            pendingLimit={order.pendingLimit}
            onOpenOrders={onOpenOrders}
          />
        )}
        <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {invoiceEnabled && (
            <>
              <span>
                {t("luchikey.walletMoney.payExtra.invoiceFooterHint")}
              </span>
              <PillButton
                variant="link"
                size="sm"
                className="h-auto p-0 text-[12px]"
                onClick={() => {
                  onClose();
                  openInvoicesPage({ source: "gateway" });
                }}
              >
                {t("luchikey.walletMoney.payExtra.invoiceFooterAction")}
              </PillButton>
              <span aria-hidden="true">·</span>
            </>
          )}
          {support.enabled ? (
            <PillButton
              variant="link"
              size="sm"
              className="h-auto p-0 text-[12px]"
              onClick={onOpenOrders}
            >
              {t("luchikey.walletMoney.payExtra.afterSalesLink")}
            </PillButton>
          ) : (
            <ContactSupportLink
              className="text-[12px]"
              topic={t("luchikey.coupons.contactTopic")}
            />
          )}
        </div>
      </div>
      <DialogActions>
        <PillButton variant="muted" disabled={creating} onClick={onClose}>
          {t("common.cancel")}
        </PillButton>
        <PillButton
          type="submit"
          loading={creating}
          icon={card ? ExternalLink : undefined}
          disabled={
            creating ||
            closed ||
            noMethods ||
            (!card && allOverLimit) ||
            !method ||
            selected?.available === false ||
            (!card && couponBlocks)
          }
        >
          {payLabel}
        </PillButton>
      </DialogActions>
    </form>
  );
}

/**
 * 金额不对、下单失败（带「联系客服」）、待支付太多（去「我的订单」）。
 * 排在可滚动正文最下面（选券、明细、抽奖提示都在它上面）：下单失败时滚到能看见的地方，
 * 不然按钮在滚动区外，点了「付款」只看到没反应。
 */
function FormProblems({
  problem,
  error,
  pendingLimit,
  onOpenOrders,
}: {
  problem: string | null;
  error: string | null;
  pendingLimit: boolean;
  onOpenOrders: () => void;
}) {
  const { t } = useTranslation();
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) boxRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);
  const text = error ?? problem;
  if (!text) return null;
  return (
    <div ref={boxRef} className="flex flex-col gap-1.5">
      <FormErrorAlert>{text}</FormErrorAlert>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {pendingLimit && (
          <PillButton
            variant="link"
            icon={ListOrdered}
            className="-ms-2.5"
            onClick={onOpenOrders}
          >
            {t("luchikey.pay.openOrders")}
          </PillButton>
        )}
        {error && (
          <ContactSupportLink
            topic={t("luchikey.coupons.contactTopic")}
            detail={error}
          />
        )}
      </div>
    </div>
  );
}
