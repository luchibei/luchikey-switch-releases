import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ExternalLink, ListOrdered } from "lucide-react";
import {
  DialogActions,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import type {
  CheckoutInfo,
  CreatedOrder,
  PayMethod,
} from "@/lib/api/relayPayment";
import {
  amountProblem,
  formatPayAmount,
  isCardMethod,
  orderMethods,
  quoteTopUp,
  type BonusMode,
  type BonusTier,
  type TopUpQuote,
} from "@/lib/luchikey/payment";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";
import { useOpenRelayConsole } from "../../useOpenRelayConsole";
import { AmountField } from "./AmountField";
import { CouponPicker } from "./CouponPicker";
import { readLastChoice } from "./lastChoice";
import { MethodPicker } from "./MethodPicker";
import { methodsByName } from "./paymentText";
import {
  useOnPaymentReopen,
  useRefreshOnPaymentSwitch,
} from "./paymentSwitches";
import { CouponQuotePanel, QuotePanel } from "./QuotePanel";
import { TopUpHeading } from "./TopUpHeading";
import { useTopUpCoupon } from "./useTopUpCoupon";
import { useTopUpState } from "./useTopUpState";
import { useTopUpSubmit } from "./useTopUpSubmit";

interface AmountFormProps {
  info: CheckoutInfo;
  /** 优惠模式（config 里取；取不到按赠送） */
  configMode: BonusMode;
  onCreated: (order: CreatedOrder) => void;
  onClose: () => void;
  onCreatingChange: (creating: boolean) => void;
  onOpenOrders: () => void;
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

/** 金额对这种方式行不行（总的上下限只用来挑快捷金额；按这种方式含手续费的实付算） */
function amountProblemText(
  t: TFunction,
  amount: number,
  method: PayMethod,
  quote: TopUpQuote,
  locale: string,
): string | null {
  const issue = amountProblem(amount, method, quote);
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

/**
 * 充值第一步：付款方式、金额、优惠券，下面是实付和到账的明细。用券时明细全按网关的试算，
 * 试算出来之前不让付（免得按旧数付）。
 */
export function AmountForm(props: AmountFormProps) {
  const { info, onClose, onOpenOrders } = props;
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { watchRecharge } = useRelayAccount();
  const openConsole = useOpenRelayConsole();
  const last = useMemo(readLastChoice, []);
  const [amountText, setAmountText] = useState(last?.amount ?? "");
  const methods = useMemo(() => methodsByName(info), [info]);
  const names = useMemo(() => orderMethods([...methods.keys()]), [methods]);
  const [method, setMethod] = useDefaultMethod(
    names,
    methods,
    last?.method ?? null,
  );
  const order = useTopUpSubmit(props);
  const { creating } = order;
  const topUp = useTopUpState();
  // 结账信息说关了余额直充，或公开设置说关了在线支付 / 余额直充：都不让付，说明为什么
  const closed = info.balanceDisabled || topUp !== "available";
  const closedText =
    topUp === "paymentOff"
      ? t("luchikey.pay.paymentDisabled")
      : t("luchikey.pay.balanceDisabled");

  const selected = method ? methods.get(method) : undefined;
  const currency = selected?.currency ?? "CNY";
  const amount = Number(amountText);
  const validAmount =
    amountText.trim() !== "" && Number.isFinite(amount) && amount > 0;
  const card = method ? isCardMethod(method) : false;
  const quote =
    selected && validAmount
      ? quoteTopUp({
          amount,
          method: selected,
          tiers: bonusTiers(info),
          multiplier: info.multiplier,
          mode: info.campaign ? "bonus" : props.configMode,
          globalFeeRate: info.globalFeeRate,
        })
      : null;
  const problem =
    selected && validAmount && quote
      ? amountProblemText(t, amount, selected, quote, locale)
      : null;
  const coupon = useTopUpCoupon({
    enabled: !closed && !card,
    amount: validAmount ? amount : null,
    method: card ? null : method,
    currency,
  });
  useRefreshOnPaymentSwitch({
    checkoutClosed: info.balanceDisabled,
    settingsOpen: topUp === "available",
    quoteError: coupon.quoteState.error,
  });
  // 关着时被拒的「没下成单：…关了」在重新开放后过时了：清掉，免得和能点的「去付款」矛盾
  useOnPaymentReopen(closed, order.clearSwitchRefusal);
  // 用券时等网关试算出来（或改了金额正在重算）才能付，按的就是显示的那个数
  const couponBlocks =
    coupon.activeId !== null &&
    validAmount &&
    (coupon.quote === null || coupon.quoteState.settling);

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
    if (!validAmount || problem) {
      order.setError(problem ?? t("luchikey.pay.needAmount"));
      return;
    }
    if (couponBlocks) return;
    void order.submit({
      amount,
      amountText: amountText.trim(),
      method,
      couponId: coupon.activeId,
    });
  };

  const payLabel = card
    ? t("luchikey.pay.payInBrowser")
    : creating
      ? t("luchikey.pay.creating")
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
              amount: formatPayAmount(quote.total.max, quote.currency, locale),
            })
          : t("luchikey.pay.pay");

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <TopUpHeading />
      <div className="flex max-h-[min(62vh,540px)] flex-col gap-4 overflow-y-auto px-7 py-3">
        {closed ? <FormErrorAlert>{closedText}</FormErrorAlert> : null}
        <MethodPicker
          names={names}
          methods={methods}
          method={method}
          disabled={creating}
          onChange={(next) => {
            setMethod(next);
            order.setError(null);
          }}
        />
        {!card && (
          <AmountField
            currency={currency}
            globalMin={info.globalMin}
            globalMax={info.globalMax}
            bonusNotice={info.bonusNotice}
            value={amountText}
            disabled={creating}
            onChange={(next) => {
              setAmountText(next);
              order.setError(null);
            }}
          />
        )}
        {!card && !closed && (
          <CouponPicker
            coupons={coupon.coupons}
            loadFailed={coupon.loadFailed}
            onReload={coupon.reload}
            selectedId={coupon.selectedId}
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
        {!card && coupon.quote && (
          <CouponQuotePanel quote={coupon.quote} locale={locale} />
        )}
        {!card && coupon.activeId === null && quote && !problem && (
          <QuotePanel quote={quote} locale={locale} />
        )}
        {card && (
          <p className="m-0 rounded-[14px] bg-[var(--lk-fill)] px-3 py-2.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
            {t("luchikey.pay.cardHint")}
          </p>
        )}
        {/* 关着时顶上已经说了原因：下单被拒的那条（还带「联系客服」）不再重复 */}
        {!closed && (
          <FormProblems
            problem={problem}
            error={order.error}
            pendingLimit={order.pendingLimit}
            onOpenOrders={onOpenOrders}
          />
        )}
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

/** 金额不对、下单失败（带「联系客服」）、待支付太多（去「我的订单」） */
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
  const text = error ?? problem;
  if (!text) return null;
  return (
    <div className="flex flex-col gap-1.5">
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
