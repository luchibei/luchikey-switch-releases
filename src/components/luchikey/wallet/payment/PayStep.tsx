import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  Clock,
  Copy,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  TriangleAlert,
} from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import { paymentApi, type CreatedOrder } from "@/lib/api/relayPayment";
import { settingsApi } from "@/lib/api/settings";
import { copyText } from "@/lib/clipboard";
import { formatUsd } from "@/lib/luchikey/format";
import {
  formatPayAmount,
  isBinanceMethod,
  isCryptoMethod,
  isUidTransferMethod,
  type OrderPhase,
} from "@/lib/luchikey/payment";
import { getCalibratedNowMs } from "@/lib/luchikey/paymentClock";
import { forgetPayment } from "@/lib/luchikey/paymentStore";
import { safePaymentUrl } from "@/lib/luchikey/safeUrl";
import { stopSubscriptionWatch } from "@/lib/luchikey/subscriptionWatch";
import { reportFrontendError } from "@/lib/frontendLogger";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";
import { couponKeys } from "../coupons/couponQueries";
import { CryptoDetails, CryptoHashForm } from "./CryptoPayment";
import { MethodBadge } from "./MethodBadge";
import { alreadyPaidMessage } from "./orderStatus";
import { PaidPanel, useCreditedRefresh } from "./PaidPanel";
import { QrCode } from "./QrCode";
import { ReviewPanel, useReviewEffects } from "./ReviewPanel";
import { BinanceClaimForm, UidTransferDetails } from "./UidTransferPayment";
import { methodLabel, paymentErrorText } from "./paymentText";
import { useOrderWatch } from "./useOrderWatch";
import { useTopUpState } from "./useTopUpState";

const QR_SIZE = 208;
const SECOND_MS = 1000;

type PayKind = "qr" | "crypto" | "uid" | "browser" | "none";

/** `payUrl`：已经过 https 检查的付款页（本机早先记下的订单也再查一次） */
function payKind(order: CreatedOrder, payUrl: string | null): PayKind {
  if (order.cryptoAddress) return "crypto";
  if (isUidTransferMethod(order.paymentType)) return "uid";
  const mode = order.paymentMode?.trim().toLowerCase() ?? "";
  const prefersBrowser = mode === "redirect" || mode === "popup";
  if (payUrl && (prefersBrowser || !order.qrCode)) return "browser";
  if (order.qrCode) return "qr";
  return payUrl ? "browser" : "none";
}

/** 还剩多久（毫秒）；使用服务端校准时钟避免本机时钟偏差；页面隐藏时暂停 1 秒定时，切回前台立刻同步 */
function useRemaining(expiresAt: string | null): number | null {
  const deadline = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  const [now, setNow] = useState(() => getCalibratedNowMs());
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    if (getCalibratedNowMs() >= deadline) {
      setNow(getCalibratedNowMs());
      return;
    }
    let timer: number | null = null;
    const stop = () => {
      if (timer === null) return;
      window.clearInterval(timer);
      timer = null;
    };
    const sync = () => {
      const current = getCalibratedNowMs();
      setNow(current);
      if (current >= deadline) stop();
    };
    const start = () => {
      if (
        timer !== null ||
        document.hidden ||
        getCalibratedNowMs() >= deadline
      ) {
        return;
      }
      timer = window.setInterval(sync, SECOND_MS);
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        sync();
        start();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [deadline]);
  return Number.isFinite(deadline) ? Math.max(0, deadline - now) : null;
}

/** 把页面上的黑白二维码 SVG 渲染到 Canvas 并导出 PNG 下载 */
async function saveQrSvgAsPng(
  container: HTMLElement | null,
  fileName: string,
): Promise<boolean> {
  const svg = container?.querySelector("svg.lk-qr");
  if (!svg || typeof document === "undefined") return false;
  const xml = new XMLSerializer().serializeToString(svg);
  const svgBlob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
  const blobUrl = URL.createObjectURL(svgBlob);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("qr image decode failed"));
      img.src = blobUrl;
    });
    const canvas = document.createElement("canvas");
    const size = 480;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, 0, 0, size, size);
    const pngUrl = canvas.toDataURL("image/png");
    const link = document.createElement("a");
    link.href = pngUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    return true;
  } catch {
    return false;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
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
  const { status, reportError, watchRecharge, stopRechargeWatch } =
    useRelayAccount();
  const watch = useOrderWatch(
    order.orderId,
    order.outTradeNo,
    order.paymentType,
  );
  const remaining = useRemaining(order.expiresAt);
  const payUrl = safePaymentUrl(
    order.payUrl,
    status?.effectiveOrigin ?? status?.host,
  );
  const kind = payKind(order, payUrl);
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const qrWrapRef = useRef<HTMLDivElement>(null);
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
  // 付了款但券冲突、等人工核对：先于「已付款」「已结束」两个分支（本地取消成功的不算）
  const review = !cancelled && watch.order?.reviewRequired === true;
  const isSubscription = order.orderType === "subscription";
  const isInvoiceFee = order.orderType === "invoice_fee";
  // 订单结束后能不能「重新充值」：订阅单、开票服务费单不行，网关关了充值也不行（点进去付不了）
  const canTopUpAgain =
    useTopUpState() === "available" && !isSubscription && !isInvoiceFee;
  const method = methodLabel(t, order.paymentType);
  const payAmount = formatPayAmount(order.payAmount, order.currency, locale);
  const expiredCrypto =
    phase === "expired" &&
    (kind === "crypto" || isCryptoMethod(order.paymentType));
  const isBinance = isBinanceMethod(order.paymentType);
  const uidDetails =
    kind === "uid"
      ? isBinance
        ? (watch.order?.binancePay ?? order.binancePay ?? null)
        : (watch.order?.okxPay ?? order.okxPay ?? null)
      : null;
  const endedBinanceClaimable =
    isBinance && (phase === "expired" || phase === "cancelled");
  const canRecheckEnded =
    Boolean(order.outTradeNo.trim()) &&
    (phase === "expired" || phase === "failed" || endedBinanceClaimable);

  // 付款页在浏览器里：进这一步时打开一次（已过期或非待支付订单不再外跳）
  const opened = useRef(false);
  useEffect(() => {
    if (
      expiredCrypto ||
      remaining === 0 ||
      phase !== "pending" ||
      kind !== "browser" ||
      opened.current ||
      !payUrl
    ) {
      return;
    }
    opened.current = true;
    void settingsApi.openExternal(payUrl).catch(() => undefined);
  }, [expiredCrypto, remaining, phase, kind, payUrl]);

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
  useReviewEffects(review, order.orderId);
  useEffect(() => {
    // 待核对的单不会马上到账：不盯余额、不提示到账（useReviewEffects 已经处理）
    if (phase === "pending" || review) return;
    if (phase !== "expired" || kind !== "crypto") {
      forgetPayment(order.orderId);
    }
    if (phase !== "paid") return;

    if (!paidHandledRef.current) {
      paidHandledRef.current = true;
      void queryClient.invalidateQueries({
        queryKey: ["luchikey-relay", "payment-orders"],
      });
      if (!credited && !isSubscription && !isInvoiceFee) {
        // 付了、网关还在入账：让钱包接着盯余额，真加上时由它提示（订阅与开票服务费不加钱包余额）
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
        isInvoiceFee
          ? t("luchikey.invoiceFeeOrder.paidTitle", {
              defaultValue: "开票服务费已支付",
            })
          : isSubscription
            ? t("luchikey.subscriptions.subPaidNotice")
            : t("luchikey.pay.arrived", {
                amount: formatUsd(order.amount, locale),
              }),
      );
    }
  }, [
    phase,
    review,
    kind,
    credited,
    isSubscription,
    isInvoiceFee,
    order.orderId,
    order.amount,
    locale,
    queryClient,
    t,
    watchRecharge,
    stopRechargeWatch,
  ]);
  useCreditedRefresh(credited, isSubscription, isInvoiceFee);
  // 用了券的单结束了（付了 → 券已使用；过期、失败 → 网关把券退回来）：券包和选券列表跟着刷新
  const couponSettledRef = useRef(false);
  const usedCoupon = Boolean(watch.order?.coupon);
  useEffect(() => {
    if (phase === "pending" || !usedCoupon || couponSettledRef.current) return;
    couponSettledRef.current = true;
    void queryClient.invalidateQueries({ queryKey: couponKeys.all });
  }, [phase, usedCoupon, queryClient]);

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
        toast.info(alreadyPaidMessage(t, order.orderType));
        // 渠道那边其实已经付了：再查一次，按已付款处理
        await watch.checkNow();
      } else {
        forgetPayment(order.orderId);
        // 取消后网关把占着的券退回来（和「我的订单」里取消一样刷新券；
        // 还没查到订单详情时不知道用没用券，照样刷新）
        couponSettledRef.current = true;
        if (mountedRef.current) setCancelled(true);
        void queryClient.invalidateQueries({
          queryKey: ["luchikey-relay", "payment-orders"],
        });
        void queryClient.invalidateQueries({ queryKey: couponKeys.all });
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

  if (review && watch.order) {
    return (
      <ReviewPanel
        order={order}
        onClose={onClose}
        onOpenOrders={onOpenOrders}
      />
    );
  }

  if (phase === "paid") {
    return (
      <PaidPanel
        order={order}
        latest={watch.order}
        credited={credited}
        onClose={onClose}
        onOpenOrders={onOpenOrders}
      />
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
              key={order.orderId}
              order={order}
              onCheckNow={() => void watch.checkNow().catch(() => undefined)}
            />
          </div>
        )}
        {endedBinanceClaimable && (
          <div className="min-h-0 flex-auto overflow-y-auto px-7 py-2">
            <BinanceClaimForm
              order={order}
              defaultOpen
              onClaimed={() => void watch.checkNow().catch(() => undefined)}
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
          {(expiredCrypto || canRecheckEnded) && (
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
              {expiredCrypto
                ? t("luchikey.pay.checkNow")
                : t("luchikey.walletMoney.payExtra.checkPaidNow")}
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
  const isCryptoCheckout =
    kind === "browser" &&
    isCryptoMethod(order.paymentType) &&
    !order.cryptoAddress;

  return (
    <>
      <DialogHeading
        icon={Clock}
        tone="blue"
        title={t("luchikey.pay.waitingTitle", { method })}
        description={
          kind === "uid"
            ? t(
                isBinance
                  ? "luchikey.walletMoney.uidPay.binanceHint"
                  : "luchikey.walletMoney.uidPay.okxHint",
              )
            : t(
                isCryptoCheckout
                  ? "luchikey.pay.waitingHint.cryptoCheckout"
                  : `luchikey.pay.waitingHint.${kind}`,
                { method },
              )
        }
      />
      {/* 窗口矮时只滚这一块（USDT 有地址二维码和哈希输入，最高）：标题和底下的按钮一直看得见 */}
      <div className="min-h-0 flex-auto overflow-y-auto">
        <div className="flex flex-col items-center gap-3 px-7 py-3">
          <div className="flex items-center gap-2">
            <MethodBadge method={order.paymentType} size={28} />
            <span className="lk-num text-[24px] font-extrabold leading-8 tracking-[-0.01em] text-[var(--lk-ink-1)]">
              {kind === "crypto" && order.cryptoAmount
                ? `${order.cryptoAmount} ${order.cryptoToken ?? "USDT"}`
                : kind === "uid" && uidDetails?.exactAmount
                  ? `${uidDetails.exactAmount} USDT`
                  : payAmount}
            </span>
          </div>
          {timedOut ? (
            <div className="flex w-full flex-col gap-3">
              <FormErrorAlert>{t("luchikey.pay.qrExpired")}</FormErrorAlert>
              {canTopUpAgain && (
                <PillButton
                  variant="soft"
                  icon={RotateCcw}
                  className="self-center"
                  onClick={onRestart}
                >
                  {t("luchikey.pay.again")}
                </PillButton>
              )}
              {kind === "crypto" && (
                <CryptoHashForm
                  key={order.orderId}
                  order={order}
                  onCheckNow={() =>
                    void watch.checkNow().catch(() => undefined)
                  }
                />
              )}
              {kind === "uid" && isBinance && (
                <BinanceClaimForm
                  order={order}
                  defaultOpen
                  onClaimed={() => void watch.checkNow().catch(() => undefined)}
                />
              )}
            </div>
          ) : (
            <>
              {kind === "qr" && order.qrCode && (
                <div
                  ref={qrWrapRef}
                  className="flex flex-col items-center gap-2.5"
                >
                  <QrCode
                    text={order.qrCode}
                    size={QR_SIZE}
                    label={t("luchikey.pay.qrLabel", { method })}
                  />
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <PillButton
                      size="sm"
                      variant="outline"
                      icon={Copy}
                      onClick={() => {
                        const link = payUrl || order.qrCode;
                        if (!link) return;
                        void copyText(link).then(
                          () =>
                            toast.success(
                              t("luchikey.walletMoney.payExtra.payLinkCopied"),
                            ),
                          () => toast.error(t("luchikey.affiliate.copyFailed")),
                        );
                      }}
                    >
                      {t("luchikey.walletMoney.payExtra.copyPayLink")}
                    </PillButton>
                    <PillButton
                      size="sm"
                      variant="outline"
                      icon={Download}
                      onClick={() => {
                        void saveQrSvgAsPng(
                          qrWrapRef.current,
                          `luchikey-qr-${order.outTradeNo || order.orderId}.png`,
                        ).then((ok) => {
                          if (ok) {
                            toast.success(
                              t("luchikey.walletMoney.payExtra.qrSaved"),
                            );
                          } else {
                            toast.error(
                              t("luchikey.walletMoney.payExtra.qrSaveFailed"),
                            );
                          }
                        });
                      }}
                    >
                      {t("luchikey.walletMoney.payExtra.saveQrPng")}
                    </PillButton>
                  </div>
                </div>
              )}
              {kind === "crypto" && (
                <CryptoDetails
                  key={order.orderId}
                  order={order}
                  onCheckNow={() =>
                    void watch.checkNow().catch(() => undefined)
                  }
                />
              )}
              {kind === "uid" && (
                <UidTransferDetails
                  order={order}
                  details={uidDetails}
                  isBinance={isBinance}
                  loading={watch.checking && !uidDetails}
                  consoleUrl={payUrl}
                  onClaimed={() => void watch.checkNow().catch(() => undefined)}
                />
              )}
              {kind === "browser" && payUrl && (
                <>
                  {isCryptoCheckout && (
                    <p className="m-0 w-full rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3.5 py-2.5 text-[12.5px] leading-5 text-[var(--lk-status-warn-fg)]">
                      {t("luchikey.pay.cryptoCheckoutWarning")}
                    </p>
                  )}
                  <PillButton
                    variant="outline"
                    icon={ExternalLink}
                    onClick={() =>
                      void settingsApi
                        .openExternal(payUrl)
                        .catch((error: unknown) => {
                          reportFrontendError(
                            "[PayStep] Failed to open payment URL",
                            error,
                          );
                          toast.error(paymentErrorText(t, error));
                        })
                    }
                  >
                    {t(
                      isCryptoCheckout
                        ? "luchikey.pay.openCheckout"
                        : "luchikey.pay.reopen",
                    )}
                  </PillButton>
                </>
              )}
              {kind === "none" && (
                <FormErrorAlert>
                  {t("luchikey.pay.noInstructions")}
                </FormErrorAlert>
              )}
            </>
          )}
          {!timedOut && (
            <StatusLine
              remaining={remaining}
              watchTimedOut={watch.watchTimedOut}
              isSubscription={isSubscription}
              isInvoiceFee={isInvoiceFee}
              credited={
                isSubscription || isInvoiceFee
                  ? payAmount
                  : formatUsd(order.amount, locale)
              }
              orderNo={order.outTradeNo}
            />
          )}
          {watch.watchTimedOut && !timedOut && (
            <FormErrorAlert>
              {t("luchikey.pay.watchTimedOut", {
                defaultValue: "自动检测已停止，请点击「我已付款」手动刷新",
              })}
            </FormErrorAlert>
          )}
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
          variant="danger"
          className="me-auto"
          loading={cancelling}
          onClick={() => setConfirmCancel(true)}
        >
          {t("luchikey.pay.cancelOrder")}
        </PillButton>
        <PillButton variant="muted" disabled={cancelling} onClick={onClose}>
          {t("luchikey.pay.payLater")}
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
        pending={cancelling}
        onConfirm={async () => {
          await cancel();
          if (mountedRef.current) setConfirmCancel(false);
        }}
        onCancel={() => {
          if (!cancelling) setConfirmCancel(false);
        }}
      />
    </>
  );
}

/** 等待付款时的一行：读屏在状态变化时念出来 */
function StatusLine({
  remaining,
  watchTimedOut,
  isSubscription,
  isInvoiceFee,
  credited,
  orderNo,
}: {
  remaining: number | null;
  watchTimedOut?: boolean;
  isSubscription?: boolean;
  isInvoiceFee?: boolean;
  credited: string;
  orderNo: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-1 text-center">
      {!watchTimedOut && (
        <p
          role="status"
          aria-live="polite"
          className="lk-num m-0 flex items-center gap-1.5 text-[12.5px] font-semibold leading-[18px] text-[var(--lk-ink-2)]"
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full bg-[var(--lk-link)] motion-safe:animate-pulse"
          />
          {isInvoiceFee
            ? t("luchikey.invoiceFeeOrder.waitingStatus", {
                amount: credited,
                defaultValue: `等待支付开票服务费 · ${credited}`,
              })
            : isSubscription
              ? `${t("luchikey.subscriptions.orderTypeSubscription")} · ${credited}`
              : t("luchikey.pay.waiting", { credited })}
        </p>
      )}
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
