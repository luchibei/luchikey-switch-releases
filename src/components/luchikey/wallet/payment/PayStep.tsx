import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  CircleCheck,
  Check,
  Clock,
  Copy,
  ExternalLink,
  ListOrdered,
  RefreshCw,
  RotateCcw,
  TriangleAlert,
} from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FormErrorAlert,
  IconCircleButton,
  PillButton,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import { paymentApi, type CreatedOrder } from "@/lib/api/relayPayment";
import { settingsApi } from "@/lib/api/settings";
import { formatUsd } from "@/lib/luchikey/format";
import { formatPayAmount, type OrderPhase } from "@/lib/luchikey/payment";
import { forgetPayment } from "@/lib/luchikey/paymentStore";
import { safePaymentUrl } from "@/lib/luchikey/safeUrl";
import { stopSubscriptionWatch } from "@/lib/luchikey/subscriptionWatch";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { MethodBadge } from "./MethodBadge";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";
import { QrCode } from "./QrCode";
import { methodLabel, paymentErrorText } from "./paymentText";
import { useOrderWatch } from "./useOrderWatch";
import { useTopUpState } from "./useTopUpState";

const QR_SIZE = 208;
const SECOND_MS = 1000;
/** 交易哈希：0x 开头的 64 位十六进制（EVM 链），或 64 位十六进制（TRON） */
const TX_HASH_PATTERN = /^(0x)?[0-9a-fA-F]{64}$/;

type PayKind = "qr" | "crypto" | "browser" | "none";

/** `payUrl`：已经过 https 检查的付款页（本机早先记下的订单也再查一次） */
function payKind(order: CreatedOrder, payUrl: string | null): PayKind {
  if (order.cryptoAddress) return "crypto";
  const mode = order.paymentMode?.trim().toLowerCase() ?? "";
  const prefersBrowser = mode === "redirect" || mode === "popup";
  if (payUrl && (prefersBrowser || !order.qrCode)) return "browser";
  if (order.qrCode) return "qr";
  return payUrl ? "browser" : "none";
}

/** 还剩多久（毫秒）；没给到期时间时 null */
function useRemaining(expiresAt: string | null): number | null {
  const deadline = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(deadline) || Date.now() >= deadline) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= deadline) {
        window.clearInterval(timer);
      }
    }, SECOND_MS);
    return () => window.clearInterval(timer);
  }, [deadline]);
  return Number.isFinite(deadline) ? Math.max(0, deadline - now) : null;
}

function formatCountdown(ms: number): string {
  const total = Math.ceil(ms / SECOND_MS);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

interface PayStepProps {
  order: CreatedOrder;
  /** 过期、取消后「重新充值」 */
  onRestart: () => void;
  onClose: () => void;
  onCancellingChange?: (cancelling: boolean) => void;
  onOpenOrders: () => void;
}

/** 付款这一步：二维码 / USDT 地址 / 浏览器付款页，下面一行实时状态；到账了换成成功页 */
export function PayStep({
  order,
  onRestart,
  onClose,
  onCancellingChange,
  onOpenOrders,
}: PayStepProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const { reportError, watchRecharge, stopRechargeWatch } = useRelayAccount();
  const watch = useOrderWatch(
    order.orderId,
    order.outTradeNo,
    order.paymentType,
  );
  const remaining = useRemaining(order.expiresAt);
  const payUrl = safePaymentUrl(order.payUrl);
  const kind = payKind(order, payUrl);
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const mountedRef = useRef(true);
  const cancellingRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (cancellingRef.current) {
        cancellingRef.current = false;
        onCancellingChange?.(false);
      }
    };
  }, [onCancellingChange]);
  const phase: OrderPhase = cancelled ? "cancelled" : watch.phase;
  const credited = !cancelled && watch.credited;
  const isSubscription = order.orderType === "subscription";
  // 订单结束后能不能「重新充值」：订阅单不行，网关关了充值也不行（点进去付不了）
  const canTopUpAgain = useTopUpState() === "available" && !isSubscription;
  const method = methodLabel(t, order.paymentType);
  const payAmount = formatPayAmount(order.payAmount, order.currency, locale);
  const expiredCrypto = phase === "expired" && kind === "crypto";

  // 付款页在浏览器里：进这一步时打开一次
  const opened = useRef(false);
  useEffect(() => {
    if (kind !== "browser" || opened.current || !payUrl) return;
    opened.current = true;
    void settingsApi.openExternal(payUrl).catch(() => undefined);
  }, [kind, payUrl]);

  // 倒计时归零时主动向网关核验一次状态（避免界面停在待支付）
  const zeroCheckedRef = useRef(false);
  useEffect(() => {
    if (phase !== "pending" || remaining !== 0 || zeroCheckedRef.current)
      return;
    zeroCheckedRef.current = true;
    void watch.checkNow().catch(() => undefined);
  }, [phase, remaining, watch]);

  // 已付款（未入账）与已到账分开处理：避免经历 PAID -> COMPLETED 时漏掉到账提示和停止余额监听
  const paidHandledRef = useRef(false);
  const creditedAnnouncedRef = useRef(false);
  useEffect(() => {
    if (phase === "pending") return;
    if (phase !== "expired" || kind !== "crypto") {
      forgetPayment(order.orderId);
    }
    if (phase !== "paid") return;

    if (!paidHandledRef.current) {
      paidHandledRef.current = true;
      void queryClient.invalidateQueries({
        queryKey: ["luchikey-relay", "payment-orders"],
      });
      if (!credited && !isSubscription) {
        // 付了、网关还在入账：让钱包接着盯余额，真加上时由它提示（订阅不加钱包余额，不用盯余额）
        watchRecharge();
      }
    }

    if (credited && !creditedAnnouncedRef.current) {
      creditedAnnouncedRef.current = true;
      // 已经加到余额里：这里提示一次，钱包那边的「到账」不用再弹
      stopRechargeWatch();
      if (isSubscription) stopSubscriptionWatch();
      void queryClient.invalidateQueries({
        queryKey: ["luchikey-relay", "payment-orders"],
      });
      toast.success(
        isSubscription
          ? t("luchikey.subscriptions.subPaidNotice")
          : t("luchikey.pay.arrived", {
              amount: formatUsd(order.amount, locale),
            }),
      );
    }
  }, [
    phase,
    kind,
    credited,
    isSubscription,
    order.orderId,
    order.amount,
    locale,
    queryClient,
    t,
    watchRecharge,
    stopRechargeWatch,
  ]);
  // 加到余额里了：刷新会员卡上的余额和兑换记录（入账时网关生成一张兑换码当场兑换掉，
  // 兑换记录里多一条「+$x」；扫码付款时窗口一直在前台，这里不刷新就要等用户自己点「刷新」）
  const refreshed = useRef(false);
  useEffect(() => {
    if (!credited || refreshed.current) return;
    refreshed.current = true;
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.dashboard });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.subscriptions,
    });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.groups });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.pricing });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.platformQuotas,
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.redeemHistory,
    });
  }, [credited, queryClient]);

  const cancel = async () => {
    if (cancelling || cancellingRef.current) return;
    cancellingRef.current = true;
    setCancelling(true);
    onCancellingChange?.(true);
    const target = captureProfileTarget(queryClient);
    try {
      const result = await paymentApi.cancel(order.orderId);
      if (!isSameSessionTarget(queryClient, target)) return;
      if (result.alreadyPaid) {
        toast.info(t("luchikey.orders.alreadyPaid"));
        // 渠道那边其实已经付了：再查一次，按已付款处理
        await watch.checkNow();
      } else {
        forgetPayment(order.orderId);
        if (mountedRef.current) setCancelled(true);
        void queryClient.invalidateQueries({
          queryKey: ["luchikey-relay", "payment-orders"],
        });
      }
    } catch (error) {
      if (!isSameSessionTarget(queryClient, target)) {
        return;
      }
      toast.error(
        t("luchikey.pay.cancelFailed", { error: paymentErrorText(t, error) }),
      );
      reportError(error);
    } finally {
      if (cancellingRef.current) {
        cancellingRef.current = false;
        onCancellingChange?.(false);
      }
      if (mountedRef.current) setCancelling(false);
    }
  };

  if (phase === "paid") {
    return (
      <>
        <DialogHeading
          icon={CircleCheck}
          tone="green"
          title={t(
            credited ? "luchikey.pay.paidTitle" : "luchikey.pay.creditingTitle",
          )}
          description={
            isSubscription
              ? t("luchikey.subscriptions.subPaidNotice")
              : t(
                  credited
                    ? "luchikey.pay.paidSubtitle"
                    : "luchikey.pay.creditingSubtitle",
                  { amount: formatUsd(order.amount, locale) },
                )
          }
        />
        <div className="px-7 py-3">
          <p className="lk-num m-0 text-center text-[32px] font-extrabold leading-10 text-[var(--lk-status-ok-fg)]">
            {isSubscription ? payAmount : `+${formatUsd(order.amount, locale)}`}
          </p>
        </div>
        <DialogActions>
          <PillButton
            variant="outline"
            icon={ListOrdered}
            onClick={onOpenOrders}
          >
            {t("luchikey.pay.openOrders")}
          </PillButton>
          <PillButton onClick={onClose}>{t("luchikey.pay.done")}</PillButton>
        </DialogActions>
      </>
    );
  }

  if (phase !== "pending") {
    // 退款中 / 已退款 / 退款失败：钱的去向不一样，不劝人重新充值
    const refund =
      phase === "refunding" || phase === "refunded" || phase === "refundFailed";
    return (
      <>
        <DialogHeading
          icon={TriangleAlert}
          tone="amber"
          title={t(`luchikey.pay.ended.${phase}`)}
          description={
            expiredCrypto
              ? t("luchikey.pay.expiredCryptoHint")
              : t(
                  refund
                    ? "luchikey.pay.refundEndedHint"
                    : canTopUpAgain
                      ? "luchikey.pay.endedHint"
                      : "luchikey.pay.endedHintPlain",
                )
          }
        />
        {expiredCrypto && (
          <div className="min-h-0 flex-auto overflow-y-auto px-7 py-2">
            <CryptoHashForm
              order={order}
              onCheckNow={() => void watch.checkNow().catch(() => undefined)}
            />
          </div>
        )}
        <div className="px-7 pb-1">
          {/* 扣了钱没到账、退款有问题：订单号和状态一起带给客服 */}
          <ContactSupportLink
            topic={t("luchikey.coupons.contactTopic")}
            detail={t("luchikey.coupons.orders.contactDetail", {
              no: order.outTradeNo,
              status: t(`luchikey.pay.ended.${phase}`),
            })}
          />
        </div>
        <DialogActions>
          <PillButton variant="muted" onClick={onClose}>
            {t("common.close")}
          </PillButton>
          {expiredCrypto && (
            <PillButton
              variant="outline"
              icon={RefreshCw}
              loading={watch.checking}
              onClick={() => {
                void watch.checkNow().catch((error) => {
                  toast.error(paymentErrorText(t, error));
                  reportError(error);
                });
              }}
            >
              {t("luchikey.pay.checkNow")}
            </PillButton>
          )}
          {!refund && canTopUpAgain && (
            <PillButton icon={RotateCcw} onClick={onRestart}>
              {t("luchikey.pay.again")}
            </PillButton>
          )}
        </DialogActions>
      </>
    );
  }

  const timedOut = remaining === 0;

  return (
    <>
      <DialogHeading
        icon={Clock}
        tone="blue"
        title={t("luchikey.pay.waitingTitle", { method })}
        description={t(`luchikey.pay.waitingHint.${kind}`, { method })}
      />
      {/* 窗口矮时只滚这一块（USDT 有地址二维码和哈希输入，最高）：标题和底下的按钮一直看得见 */}
      <div className="min-h-0 flex-auto overflow-y-auto">
        <div className="flex flex-col items-center gap-3 px-7 py-3">
          <div className="flex items-center gap-2">
            <MethodBadge method={order.paymentType} size={28} />
            <span className="lk-num text-[24px] font-extrabold leading-8 tracking-[-0.01em] text-[var(--lk-ink-1)]">
              {kind === "crypto" && order.cryptoAmount
                ? `${order.cryptoAmount} ${order.cryptoToken ?? "USDT"}`
                : payAmount}
            </span>
          </div>
          {timedOut ? (
            <div className="flex w-full flex-col gap-3">
              <FormErrorAlert>{t("luchikey.pay.qrExpired")}</FormErrorAlert>
              {kind === "crypto" && (
                <CryptoHashForm
                  order={order}
                  onCheckNow={() =>
                    void watch.checkNow().catch(() => undefined)
                  }
                />
              )}
            </div>
          ) : (
            <>
              {kind === "qr" && order.qrCode && (
                <QrCode
                  text={order.qrCode}
                  size={QR_SIZE}
                  label={t("luchikey.pay.qrLabel", { method })}
                />
              )}
              {kind === "crypto" && (
                <CryptoDetails
                  order={order}
                  onCheckNow={() =>
                    void watch.checkNow().catch(() => undefined)
                  }
                />
              )}
              {kind === "browser" && payUrl && (
                <PillButton
                  variant="outline"
                  icon={ExternalLink}
                  onClick={() =>
                    void settingsApi
                      .openExternal(payUrl)
                      .catch((error: unknown) => {
                        console.error(
                          "[PayStep] Failed to open payment URL",
                          error,
                        );
                        toast.error(paymentErrorText(t, error));
                      })
                  }
                >
                  {t("luchikey.pay.reopen")}
                </PillButton>
              )}
              {kind === "none" && (
                <FormErrorAlert>
                  {t("luchikey.pay.noInstructions")}
                </FormErrorAlert>
              )}
            </>
          )}
          <StatusLine
            remaining={remaining}
            isSubscription={isSubscription}
            credited={
              isSubscription ? payAmount : formatUsd(order.amount, locale)
            }
            orderNo={order.outTradeNo}
          />
          {watch.error && (
            <div className="flex w-full flex-col gap-1.5">
              <FormErrorAlert>
                {t("luchikey.pay.watchFailed", {
                  error: paymentErrorText(t, watch.error),
                })}
              </FormErrorAlert>
              <ContactSupportLink
                className="self-start"
                topic={t("luchikey.coupons.contactTopic")}
                detail={t("luchikey.coupons.orders.contactDetail", {
                  no: order.outTradeNo,
                  status: paymentErrorText(t, watch.error),
                })}
              />
            </div>
          )}
        </div>
      </div>
      <DialogActions>
        <PillButton
          variant="muted"
          loading={cancelling}
          onClick={() => setConfirmCancel(true)}
        >
          {t("luchikey.pay.cancelOrder")}
        </PillButton>
        <PillButton
          variant="outline"
          icon={RefreshCw}
          loading={watch.checking}
          onClick={() => {
            void watch.checkNow().catch((error) => {
              toast.error(paymentErrorText(t, error));
              reportError(error);
            });
          }}
        >
          {t("luchikey.pay.checkNow")}
        </PillButton>
      </DialogActions>
      <ConfirmDialog
        isOpen={confirmCancel}
        title={t("luchikey.orders.cancelTitle")}
        message={t("luchikey.orders.cancelMessage")}
        confirmText={t("luchikey.orders.cancelConfirm")}
        cancelText={t("luchikey.orders.keepOrder")}
        variant="destructive"
        zIndex="top"
        onConfirm={() => {
          setConfirmCancel(false);
          void cancel();
        }}
        onCancel={() => setConfirmCancel(false)}
      />
    </>
  );
}

/** 等待付款时的一行：读屏在状态变化时念出来 */
function StatusLine({
  remaining,
  isSubscription,
  credited,
  orderNo,
}: {
  remaining: number | null;
  isSubscription?: boolean;
  credited: string;
  orderNo: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-1 text-center">
      <p
        role="status"
        aria-live="polite"
        className="lk-num m-0 flex items-center gap-1.5 text-[12.5px] font-semibold leading-[18px] text-[var(--lk-ink-2)]"
      >
        <span
          aria-hidden="true"
          className="h-2 w-2 rounded-full bg-[var(--lk-link)] motion-safe:animate-pulse"
        />
        {isSubscription
          ? `${t("luchikey.subscriptions.orderTypeSubscription")} · ${credited}`
          : t("luchikey.pay.waiting", { credited })}
      </p>
      <p className="lk-num m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
        {remaining !== null
          ? t("luchikey.pay.expiresIn", { time: formatCountdown(remaining) })
          : null}
        {remaining !== null ? " · " : null}
        {t("luchikey.pay.orderNo", { no: orderNo })}
      </p>
    </div>
  );
}

/** USDT：网络、要转的确切金额、收款地址（都能复制）、地址二维码、交易哈希 */
function CryptoDetails({
  order,
  onCheckNow,
}: {
  order: CreatedOrder;
  onCheckNow: () => void;
}) {
  const { t } = useTranslation();
  const network = [order.cryptoToken, order.cryptoNetwork]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="flex w-full flex-col items-center gap-3">
      {order.cryptoAddress && (
        <QrCode
          text={order.cryptoAddress}
          size={168}
          label={t("luchikey.pay.addressQrLabel")}
        />
      )}
      <p className="m-0 rounded-[12px] bg-[var(--lk-status-warn-bg)] px-3 py-1.5 text-center text-[12.5px] font-semibold leading-[18px] text-[var(--lk-status-warn-fg)]">
        {t("luchikey.pay.exactAmount", { network })}
      </p>
      <dl className="lk-panel m-0 grid w-full grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 px-4 py-3">
        <CopyRow
          label={t("luchikey.pay.cryptoAmount")}
          value={order.cryptoAmount ?? ""}
        />
        <CopyRow
          label={t("luchikey.pay.cryptoAddress")}
          value={order.cryptoAddress ?? ""}
          mono
        />
      </dl>
      <CryptoHashForm order={order} onCheckNow={onCheckNow} />
    </div>
  );
}

/** 补交/核验链上交易哈希（待支付和过期宽限期共用） */
function CryptoHashForm({
  order,
  onCheckNow,
}: {
  order: CreatedOrder;
  onCheckNow: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const hashId = useId();
  const [hash, setHash] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const submit = async () => {
    if (inFlightRef.current || submitting || cooldown > 0) return;
    const value = hash.trim();
    if (!TX_HASH_PATTERN.test(value)) {
      setResult(null);
      setError(t("luchikey.pay.badHash"));
      return;
    }
    setError(null);
    setResult(null);
    inFlightRef.current = true;
    setSubmitting(true);
    const target = captureProfileTarget(queryClient);
    try {
      const outcome = await paymentApi.submitTransaction(order.orderId, value);
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      if (outcome.retryAfter && outcome.retryAfter > 0) {
        setCooldown(Math.ceil(outcome.retryAfter));
      }
      if (outcome.accepted) {
        setBlocked(!outcome.canSubmit && !outcome.retryAfter);
        setResult(outcome.message || t("luchikey.pay.hashSubmitted"));
        onCheckNow();
      } else {
        setBlocked(!outcome.canSubmit && !outcome.retryAfter);
        setError(
          outcome.message || t("luchikey.pay.reason.TRANSACTION_HASH_REJECTED"),
        );
      }
    } catch (err) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      setError(paymentErrorText(t, err));
      reportError(err);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const disabledSubmit = blocked || cooldown > 0;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="flex w-full flex-col gap-1.5"
    >
      <label
        htmlFor={hashId}
        className="text-[12.5px] font-semibold leading-[18px] text-[var(--lk-ink-2)]"
      >
        {t("luchikey.pay.hashLabel")}
      </label>
      <div className="flex gap-2">
        <Input
          id={hashId}
          disabled={submitting}
          className={`${FIELD_CLASS} min-w-0 flex-1 font-mono text-[12px]`}
          placeholder={t("luchikey.pay.hashPlaceholder")}
          value={hash}
          onChange={(event) => {
            setHash(event.target.value);
            setError(null);
            setBlocked(false);
          }}
        />
        <PillButton
          type="submit"
          variant="soft"
          loading={submitting}
          disabled={disabledSubmit}
        >
          {cooldown > 0
            ? t("luchikey.pay.retryCooldown", { seconds: cooldown })
            : t("luchikey.pay.submitHash")}
        </PillButton>
      </div>
      {result && (
        <p
          role="status"
          className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-status-ok-fg)]"
        >
          {result}
        </p>
      )}
      {error && <FormErrorAlert>{error}</FormErrorAlert>}
    </form>
  );
}

function CopyRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  const { t } = useTranslation();
  const { copied, copy: copyValue } = useCopyFeedback();
  const copy = () => {
    void copyValue(value, {
      successMessage: t("luchikey.pay.copied", { what: label }),
      errorMessage: t("luchikey.pay.copyFailed"),
    });
  };
  return (
    <>
      <dt className="text-[12px] leading-4 text-[var(--lk-ink-3)]">{label}</dt>
      <dd
        className={`m-0 min-w-0 break-all text-[13px] leading-[18px] text-[var(--lk-ink-1)] ${mono ? "font-mono font-semibold" : "lk-num font-bold"}`}
      >
        {value}
      </dd>
      <IconCircleButton
        aria-label={t("luchikey.pay.copyWhat", { what: label })}
        icon={copied ? Check : Copy}
        size={32}
        onClick={copy}
      />
    </>
  );
}
