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
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import { relayQueryKeys } from "../../account/queries";
import { MethodBadge } from "./MethodBadge";
import { QrCode } from "./QrCode";
import { methodLabel, paymentErrorText } from "./paymentText";
import { useOrderWatch } from "./useOrderWatch";

const QR_SIZE = 208;
const SECOND_MS = 1000;
/** 交易哈希：0x 开头的 64 位十六进制（EVM 链），或 64 位十六进制（TRON） */
const TX_HASH_PATTERN = /^(0x)?[0-9a-fA-F]{64}$/;

type PayKind = "qr" | "crypto" | "browser" | "none";

function payKind(order: CreatedOrder): PayKind {
  if (order.cryptoAddress) return "crypto";
  const mode = order.paymentMode?.trim().toLowerCase() ?? "";
  const prefersBrowser = mode === "redirect" || mode === "popup";
  if (order.payUrl && (prefersBrowser || !order.qrCode)) return "browser";
  if (order.qrCode) return "qr";
  return order.payUrl ? "browser" : "none";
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
  onOpenOrders: () => void;
}

/** 付款这一步：二维码 / USDT 地址 / 浏览器付款页，下面一行实时状态；到账了换成成功页 */
export function PayStep({
  order,
  onRestart,
  onClose,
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
  const kind = payKind(order);
  const [cancelling, setCancelling] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const phase: OrderPhase = cancelled ? "cancelled" : watch.phase;
  const credited = !cancelled && watch.credited;
  const isSubscription = order.orderType === "subscription";
  const method = methodLabel(t, order.paymentType);
  const payAmount = formatPayAmount(order.payAmount, order.currency, locale);

  // 付款页在浏览器里：进这一步时打开一次
  const opened = useRef(false);
  useEffect(() => {
    if (kind !== "browser" || opened.current || !order.payUrl) return;
    opened.current = true;
    void settingsApi.openExternal(order.payUrl).catch(() => undefined);
  }, [kind, order.payUrl]);

  // 结束了（到账、取消、过期）：本机不再留这单的付款信息
  const announced = useRef(false);
  useEffect(() => {
    if (phase === "pending") return;
    forgetPayment(order.orderId);
    if (phase !== "paid" || announced.current) return;
    announced.current = true;
    void queryClient.invalidateQueries({
      queryKey: ["luchikey-relay", "payment-orders"],
    });
    if (credited) {
      // 已经加到余额里：这里提示一次，钱包那边的「到账」不用再弹
      stopRechargeWatch();
      toast.success(
        isSubscription
          ? t("luchikey.subscriptions.subPaidNotice")
          : t("luchikey.pay.arrived", {
              amount: formatUsd(order.amount, locale),
            }),
      );
    } else {
      // 付了、网关还在入账：让钱包接着盯余额，真加上时由它提示（现在刷新余额可能还是旧数）
      watchRecharge();
    }
  }, [
    phase,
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
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.platformQuotas,
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.redeemHistory,
    });
  }, [credited, queryClient]);

  const cancel = async () => {
    setCancelling(true);
    try {
      const result = await paymentApi.cancel(order.orderId);
      if (result.alreadyPaid) {
        // 渠道那边其实已经付了：再查一次，按已付款处理
        await watch.checkNow();
      } else {
        setCancelled(true);
        void queryClient.invalidateQueries({
          queryKey: ["luchikey-relay", "payment-orders"],
        });
      }
    } catch (error) {
      toast.error(
        t("luchikey.pay.cancelFailed", { error: paymentErrorText(t, error) }),
      );
      reportError(error);
    } finally {
      setCancelling(false);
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
          description={t(
            refund ? "luchikey.pay.refundEndedHint" : "luchikey.pay.endedHint",
          )}
        />
        <DialogActions>
          <PillButton variant="muted" onClick={onClose}>
            {t("common.close")}
          </PillButton>
          {!refund && !isSubscription && (
            <PillButton icon={RotateCcw} onClick={onRestart}>
              {t("luchikey.pay.again")}
            </PillButton>
          )}
        </DialogActions>
      </>
    );
  }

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
          {kind === "qr" && order.qrCode && (
            <QrCode
              text={order.qrCode}
              size={QR_SIZE}
              label={t("luchikey.pay.qrLabel", { method })}
            />
          )}
          {kind === "crypto" && <CryptoDetails order={order} />}
          {kind === "browser" && order.payUrl && (
            <PillButton
              variant="outline"
              icon={ExternalLink}
              onClick={() =>
                void settingsApi
                  .openExternal(order.payUrl ?? "")
                  .catch(() => undefined)
              }
            >
              {t("luchikey.pay.reopen")}
            </PillButton>
          )}
          {kind === "none" && (
            <FormErrorAlert>{t("luchikey.pay.noInstructions")}</FormErrorAlert>
          )}
          <StatusLine
            remaining={remaining}
            isSubscription={isSubscription}
            credited={
              isSubscription ? payAmount : formatUsd(order.amount, locale)
            }
            orderNo={order.outTradeNo}
          />
        </div>
      </div>
      <DialogActions>
        <PillButton
          variant="muted"
          loading={cancelling}
          onClick={() => void cancel()}
        >
          {t("luchikey.pay.cancelOrder")}
        </PillButton>
        <PillButton
          variant="outline"
          icon={RefreshCw}
          loading={watch.checking}
          onClick={() => {
            void watch.checkNow().catch((error) => reportError(error));
          }}
        >
          {t("luchikey.pay.checkNow")}
        </PillButton>
      </DialogActions>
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
function CryptoDetails({ order }: { order: CreatedOrder }) {
  const { t } = useTranslation();
  const { reportError } = useRelayAccount();
  const hashId = useId();
  const [hash, setHash] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const network = [order.cryptoToken, order.cryptoNetwork]
    .filter(Boolean)
    .join(" · ");

  const submit = async () => {
    if (submitting) return;
    const value = hash.trim();
    if (!TX_HASH_PATTERN.test(value)) {
      setError(t("luchikey.pay.badHash"));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const outcome = await paymentApi.submitTransaction(order.orderId, value);
      setResult(outcome.message || t("luchikey.pay.hashSubmitted"));
    } catch (err) {
      setError(paymentErrorText(t, err));
      reportError(err);
    } finally {
      setSubmitting(false);
    }
  };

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
      <div className="flex w-full flex-col gap-1.5">
        <label
          htmlFor={hashId}
          className="text-[12.5px] font-semibold leading-[18px] text-[var(--lk-ink-2)]"
        >
          {t("luchikey.pay.hashLabel")}
        </label>
        <div className="flex gap-2">
          <Input
            id={hashId}
            className={`${FIELD_CLASS} min-w-0 flex-1 font-mono text-[12px]`}
            placeholder={t("luchikey.pay.hashPlaceholder")}
            value={hash}
            onChange={(event) => {
              setHash(event.target.value);
              setError(null);
            }}
          />
          <PillButton
            variant="soft"
            loading={submitting}
            onClick={() => void submit()}
          >
            {t("luchikey.pay.submitHash")}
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
      </div>
    </div>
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
