import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleDollarSign, ExternalLink, ListOrdered } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FIELD_LABEL_CLASS,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { RelayAccountStatus } from "@/lib/api/relayAccount";
import {
  paymentApi,
  type CreatedOrder,
  type PayMethod,
} from "@/lib/api/relayPayment";
import { formatUsd } from "@/lib/luchikey/format";
import {
  amountPresets,
  amountProblem,
  currencyDigits,
  formatPayAmount,
  isCardMethod,
  orderMethods,
  quoteTopUp,
  type BonusMode,
  type TopUpQuote,
} from "@/lib/luchikey/payment";
import { rememberPayment } from "@/lib/luchikey/paymentStore";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { useOpenRelayConsole } from "../../useOpenRelayConsole";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../../account/queries";
import { MethodBadge } from "./MethodBadge";
import { PayStep } from "./PayStep";
import {
  isTooManyPending,
  methodLabel,
  methodsByName,
  paymentErrorText,
} from "./paymentText";

/** 上次充值的金额和方式（本机记一下，下次默认选上） */
const LAST_CHOICE_KEY = "luchikey-topup-last";
const CHECKOUT_STALE_MS = 60_000;
const CONFIG_STALE_MS = 5 * 60_000;

interface LastChoice {
  amount: string;
  method: string;
}

function readLastChoice(): LastChoice | null {
  try {
    const raw = localStorage.getItem(LAST_CHOICE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastChoice>;
    return typeof parsed.amount === "string" &&
      typeof parsed.method === "string"
      ? { amount: parsed.amount, method: parsed.method }
      : null;
  } catch {
    return null;
  }
}

function saveLastChoice(choice: LastChoice): void {
  try {
    localStorage.setItem(LAST_CHOICE_KEY, JSON.stringify(choice));
  } catch {
    // 记不住只是下次要重选
  }
}

interface TopUpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 「我的订单」里点「继续支付」：直接到付款这一步 */
  resume: CreatedOrder | null;
  onOpenOrders: () => void;
}

/**
 * 充值（原生，不再打开网页控制台）：选金额和付款方式 → 二维码就在这里扫（支付宝 / 微信），
 * USDT 给地址和金额，其他方式在浏览器里打开付款页；应用一直查订单，到账了当场提示并刷新余额。
 * 银行卡（Stripe、Airwallex）要在网页里填卡，那两种交给网页控制台。
 */
export function TopUpDialog({
  open,
  onOpenChange,
  resume,
  onOpenOrders,
}: TopUpDialogProps) {
  // 每次打开都是新挂载的（PaymentCenter 换 key），这里只取一次
  const [order, setOrder] = useState<CreatedOrder | null>(resume);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const busy = creating || cancelling;
  const close = () => {
    if (busy) return;
    onOpenChange(false);
  };
  const handleOpenChange = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-[540px]" data-testid="lk-topup-dialog">
        {open &&
          (order ? (
            <PayStep
              key={order.orderId}
              order={order}
              onRestart={() => setOrder(null)}
              onClose={close}
              onCancellingChange={setCancelling}
              onOpenOrders={onOpenOrders}
            />
          ) : (
            <AmountStep
              onCreated={setOrder}
              onClose={close}
              onCreatingChange={setCreating}
              onOpenOrders={onOpenOrders}
            />
          ))}
      </DialogContent>
    </Dialog>
  );
}

function AmountStep({
  onCreated,
  onClose,
  onCreatingChange,
  onOpenOrders,
}: {
  onCreated: (order: CreatedOrder) => void;
  onClose: () => void;
  onCreatingChange: (creating: boolean) => void;
  onOpenOrders: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const signedIn = useRelaySignedIn();
  const { watchRecharge, reportError } = useRelayAccount();
  const openConsole = useOpenRelayConsole();
  const checkout = useQuery({
    queryKey: relayQueryKeys.paymentCheckout,
    queryFn: () => paymentApi.checkoutInfo(),
    enabled: signedIn,
    staleTime: CHECKOUT_STALE_MS,
    retry: retryTransient,
  });
  // 优惠模式只在 config 里；取不到就按赠送模式预览（网关下单时会再算一遍）
  const config = useQuery({
    queryKey: relayQueryKeys.paymentConfig,
    queryFn: () => paymentApi.config(),
    enabled: signedIn,
    staleTime: CONFIG_STALE_MS,
    retry: false,
  });
  const configMode: BonusMode = config.data?.bonusMode ?? "bonus";
  const last = useMemo(readLastChoice, []);
  const [amountText, setAmountText] = useState(last?.amount ?? "");
  const [method, setMethod] = useState<string | null>(last?.method ?? null);
  const [error, setError] = useState<string | null>(null);
  const [pendingLimit, setPendingLimit] = useState(false);
  const [creating, setCreating] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const amountId = useId();
  const legendId = useId();

  const info = checkout.data;
  const methods = useMemo(
    () => (info ? methodsByName(info) : new Map<string, PayMethod>()),
    [info],
  );
  const names = useMemo(() => orderMethods([...methods.keys()]), [methods]);
  // 上次的方式没了、现在不可用（或从没选过）：选第一个能在应用里付的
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

  if (!info) {
    return (
      <>
        <TopUpHeading />
        <div className="px-7 py-3">
          {checkout.isError ? (
            <FormErrorAlert>
              {t("luchikey.pay.loadFailed", {
                error: relayErrorMessage(t, checkout.error),
              })}
            </FormErrorAlert>
          ) : (
            <div
              aria-hidden="true"
              className="h-[280px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          )}
        </div>
        <DialogActions>
          <PillButton variant="muted" onClick={onClose}>
            {t("common.cancel")}
          </PillButton>
          {checkout.isError && (
            <PillButton
              variant="outline"
              loading={checkout.isFetching}
              onClick={() => void checkout.refetch()}
            >
              {t("luchikey.home.retry")}
            </PillButton>
          )}
        </DialogActions>
      </>
    );
  }

  const selected = method ? methods.get(method) : undefined;
  // 充值返现活动（网关确认这个账号有资格时）：统一按一档赠送算，和网关下单时一样
  const tiers = info.campaign
    ? [
        {
          minAmount: 0,
          // 0.07 × 100 = 7.000000000000001：取到两位小数
          percent: Math.max(0, Math.round(info.campaign.rate * 10_000) / 100),
        },
      ]
    : info.bonusTiers;
  const bonusMode: BonusMode = info.campaign ? "bonus" : configMode;
  const currency = selected?.currency ?? "CNY";
  const amount = Number(amountText);
  const validAmount =
    amountText.trim() !== "" && Number.isFinite(amount) && amount > 0;
  const quote: TopUpQuote | null =
    selected && validAmount
      ? quoteTopUp({
          amount,
          method: selected,
          tiers,
          multiplier: info.multiplier,
          mode: bonusMode,
          globalFeeRate: info.globalFeeRate,
        })
      : null;
  const problem = (() => {
    if (!validAmount || !selected || !quote) return null;
    // 总的上下限只用来挑快捷金额；行不行按这种方式含手续费的实付算（和网页控制台一样）
    const issue = amountProblem(amount, selected, quote);
    if (!issue) return null;
    if (issue.kind === "precision") {
      return t("luchikey.pay.precision", { digits: issue.digits });
    }
    return issue.kind === "tooLow"
      ? t("luchikey.pay.methodTooLow", {
          min: formatPayAmount(issue.min, currency, locale),
        })
      : t("luchikey.pay.methodTooHigh", {
          max: formatPayAmount(issue.max, currency, locale),
        });
  })();
  const card = method ? isCardMethod(method) : false;

  const submit = async () => {
    if (
      inFlightRef.current ||
      creating ||
      info.balanceDisabled ||
      !method ||
      !selected ||
      selected.available === false
    ) {
      return;
    }
    if (card) {
      // 银行卡要在网页里填卡、做 3-D 验证：交给网页控制台，回来余额照样会刷新
      watchRecharge();
      onClose();
      void openConsole("purchase");
      return;
    }
    if (!validAmount || problem) {
      setError(problem ?? t("luchikey.pay.needAmount"));
      return;
    }
    setError(null);
    setPendingLimit(false);
    inFlightRef.current = true;
    setCreating(true);
    onCreatingChange(true);
    const target = captureProfileTarget(queryClient);
    try {
      const order = await paymentApi.createTopUp({
        amount,
        paymentType: method,
      });
      if (!isSameSessionTarget(queryClient, target)) {
        return;
      }
      const userId = queryClient.getQueryData<RelayAccountStatus>(
        relayQueryKeys.status,
      )?.user?.id;
      saveLastChoice({ amount: amountText.trim(), method });
      rememberPayment(order, Date.now(), userId);
      // 对话框关了也接着盯余额，到账了提示
      watchRecharge();
      if (!mountedRef.current) {
        return;
      }
      onCreated(order);
    } catch (err) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      setError(
        t("luchikey.pay.createFailed", { error: paymentErrorText(t, err) }),
      );
      setPendingLimit(isTooManyPending(err));
      reportError(err);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setCreating(false);
        onCreatingChange(false);
      }
    }
  };

  const presets = amountPresets(info.globalMin, info.globalMax);
  const digits = currencyDigits(currency);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TopUpHeading />
      <div className="flex max-h-[min(62vh,540px)] flex-col gap-4 overflow-y-auto px-7 py-3">
        {info.balanceDisabled ? (
          <FormErrorAlert>{t("luchikey.pay.balanceDisabled")}</FormErrorAlert>
        ) : null}
        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend id={legendId} className={cn(FIELD_LABEL_CLASS, "mb-1.5 p-0")}>
            {t("luchikey.pay.methodLabel")}
          </legend>
          <div
            role="radiogroup"
            aria-labelledby={legendId}
            className="grid grid-cols-2 gap-2"
            onKeyDown={(event) => {
              if (creating) return;
              const next = arrowTarget(event.key, names, method, methods);
              if (next === null) return;
              event.preventDefault();
              setMethod(next);
              setError(null);
              [
                ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  "[data-method]",
                ),
              ]
                .find((button) => button.dataset.method === next)
                ?.focus();
            }}
          >
            {names.map((name, index) => {
              const limits = methods.get(name);
              const checked = name === method;
              const unavailable = limits?.available === false;
              // 方向键在组里移动；Tab 只停在选中的一项（都没选时停在第一项）
              const focusable = method === null ? index === 0 : checked;
              return (
                <button
                  key={name}
                  type="button"
                  role="radio"
                  data-method={name}
                  disabled={creating}
                  aria-checked={checked}
                  aria-disabled={unavailable || creating || undefined}
                  tabIndex={focusable ? 0 : -1}
                  onClick={() => {
                    if (unavailable || creating) return;
                    setMethod(name);
                    setError(null);
                  }}
                  className={cn(
                    "flex min-w-0 items-center gap-2.5 rounded-[16px] px-3 py-2.5 text-start motion-safe:transition-colors",
                    checked
                      ? "bg-[var(--lk-selected)] shadow-[inset_0_0_0_1.5px_var(--lk-link)]"
                      : "bg-[var(--lk-fill)]",
                    !checked &&
                      !unavailable &&
                      "hover:bg-[var(--lk-fill-hover)]",
                    unavailable && "cursor-not-allowed opacity-55",
                  )}
                >
                  <MethodBadge method={name} />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
                      {methodLabel(t, name, limits?.displayName)}
                    </span>
                    <span className="truncate text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                      {unavailable
                        ? t("luchikey.pay.unavailable")
                        : isCardMethod(name)
                          ? t("luchikey.pay.cardInBrowser")
                          : limits && (limits.feeRateMax ?? limits.feeRate) > 0
                            ? t("luchikey.pay.feeRate", {
                                rate: limits.feeRateMax ?? limits.feeRate,
                              })
                            : t("luchikey.pay.noFee")}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>
        {!card && (
          <div className="flex flex-col gap-2">
            <label htmlFor={amountId} className={FIELD_LABEL_CLASS}>
              {t("luchikey.pay.amount", { currency })}
            </label>
            <div className="flex flex-wrap gap-1.5">
              {presets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={creating}
                  aria-pressed={amountText === String(preset)}
                  onClick={() => {
                    if (creating) return;
                    setAmountText(String(preset));
                    setError(null);
                  }}
                  className={cn(
                    "lk-num h-9 min-w-[64px] rounded-full px-3 text-[13.5px] font-bold motion-safe:transition-colors disabled:cursor-not-allowed disabled:opacity-55",
                    amountText === String(preset)
                      ? "bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
                      : "bg-[var(--lk-fill)] text-[var(--lk-ink-1)] hover:bg-[var(--lk-fill-hover)]",
                  )}
                >
                  {formatPayAmount(preset, currency, locale).replace(
                    /\.0+$/,
                    "",
                  )}
                </button>
              ))}
            </div>
            <input
              id={amountId}
              inputMode="decimal"
              maxLength={12}
              autoComplete="off"
              disabled={creating}
              placeholder={t("luchikey.pay.amountPlaceholder")}
              value={amountText}
              onChange={(event) => {
                const next = event.target.value.trim();
                const pattern =
                  digits === 0
                    ? /^\d*$/
                    : new RegExp(`^\\d*(\\.\\d{0,${digits}})?$`);
                if (pattern.test(next)) {
                  setAmountText(next);
                  setError(null);
                }
              }}
              className="lk-num h-11 rounded-[14px] border border-[color:var(--lk-line)] bg-[var(--lk-fill)] px-3.5 text-[16px] font-bold text-[var(--lk-ink-1)] placeholder:font-normal placeholder:text-[var(--lk-ink-3)] focus:bg-[var(--lk-page)] disabled:cursor-not-allowed disabled:opacity-55"
            />
            {info.bonusNotice && (
              <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-status-ok-fg)]">
                {info.bonusNotice}
              </p>
            )}
          </div>
        )}
        {!card && quote && !problem && (
          <QuotePanel quote={quote} locale={locale} />
        )}
        {card && (
          <p className="m-0 rounded-[14px] bg-[var(--lk-fill)] px-3 py-2.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
            {t("luchikey.pay.cardHint")}
          </p>
        )}
        {(problem || error) && (
          <FormErrorAlert>{error ?? problem}</FormErrorAlert>
        )}
        {pendingLimit && (
          <PillButton
            variant="link"
            icon={ListOrdered}
            className="-ms-2.5 self-start"
            onClick={onOpenOrders}
          >
            {t("luchikey.pay.openOrders")}
          </PillButton>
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
            info.balanceDisabled ||
            !method ||
            selected?.available === false
          }
        >
          {card
            ? t("luchikey.pay.payInBrowser")
            : creating
              ? t("luchikey.pay.creating")
              : quote && !problem
                ? t("luchikey.pay.payAmount", {
                    amount: formatPayAmount(
                      quote.total.max,
                      quote.currency,
                      locale,
                    ),
                  })
                : t("luchikey.pay.pay")}
        </PillButton>
      </DialogActions>
    </form>
  );
}

/** 方向键、Home、End 在付款方式之间移动（跳过不可用的）；不是这几个键时 null */
function arrowTarget(
  key: string,
  names: readonly string[],
  current: string | null,
  methods: ReadonlyMap<string, PayMethod>,
): string | null {
  const usable = names.filter((name) => methods.get(name)?.available !== false);
  if (usable.length === 0) return null;
  const at = current ? usable.indexOf(current) : -1;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return usable[(at + 1) % usable.length];
    case "ArrowLeft":
    case "ArrowUp":
      // 没选中能用的那项时从最后一项开始
      return usable[at <= 0 ? usable.length - 1 : at - 1];
    case "Home":
      return usable[0];
    case "End":
      return usable[usable.length - 1];
    default:
      return null;
  }
}

function TopUpHeading() {
  const { t } = useTranslation();
  return (
    <DialogHeading
      icon={CircleDollarSign}
      tone="green"
      title={t("luchikey.pay.title")}
      description={t("luchikey.pay.subtitle")}
    />
  );
}

/** 实付（含手续费）、优惠、到账：几个渠道费率不同时手续费是一个范围 */
function QuotePanel({ quote, locale }: { quote: TopUpQuote; locale: string }) {
  const { t } = useTranslation();
  const money = (value: number) =>
    formatPayAmount(value, quote.currency, locale);
  const range = (low: number, high: number) =>
    low === high ? money(low) : `${money(low)} – ${money(high)}`;
  const rows: Array<{
    id: string;
    label: string;
    value: string;
    strong?: boolean;
  }> = [
    ...(quote.discount > 0
      ? [
          {
            id: "discount",
            label: t("luchikey.pay.discount", { percent: quote.percent }),
            value: `−${money(quote.discount)}`,
          },
        ]
      : []),
    ...(quote.feeRate.max > 0
      ? [
          {
            id: "fee",
            label: t("luchikey.pay.fee"),
            value: range(quote.fee.min, quote.fee.max),
          },
        ]
      : []),
    {
      id: "total",
      label: t("luchikey.pay.total"),
      value: range(quote.total.min, quote.total.max),
      strong: true,
    },
    ...(quote.mode === "bonus" && quote.bonus > 0
      ? [
          {
            id: "bonus",
            label: t("luchikey.pay.bonus", { percent: quote.percent }),
            value: `+${formatUsd(quote.bonus, locale)}`,
          },
        ]
      : []),
    {
      id: "credited",
      label: t("luchikey.pay.credited"),
      value: formatUsd(quote.credited, locale),
      strong: true,
    },
  ];
  return (
    <dl className="lk-panel m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 px-4 py-3">
      {rows.map((row) => (
        <div key={row.id} className="contents">
          <dt className="text-[12.5px] leading-5 text-[var(--lk-ink-3)]">
            {row.label}
          </dt>
          <dd
            className={cn(
              "lk-num m-0 text-end text-[13px] leading-5",
              row.strong
                ? "font-extrabold text-[var(--lk-ink-1)]"
                : "text-[var(--lk-ink-2)]",
            )}
          >
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
