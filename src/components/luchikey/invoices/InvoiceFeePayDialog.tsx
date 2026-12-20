import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Clock, ExternalLink, RefreshCw } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { invoicesApi, type Invoice } from "@/lib/api/relayInvoices";
import { settingsApi } from "@/lib/api/settings";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { safePaymentUrl } from "@/lib/luchikey/safeUrl";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { QrCode } from "../wallet/payment/QrCode";
import { formatCny, formatInvoiceCountdown } from "./invoiceFormat";
import { invoiceQueryKeys } from "./invoiceQueries";
import { InvoiceStatusPill } from "./InvoiceStatusPill";

const POLL_INTERVAL_MS = 5_000;
const COUNTDOWN_TICK_MS = 1_000;

interface InvoiceFeePayDialogProps {
  invoice: Invoice | null;
  onClose: () => void;
  onPaid: (updated: Invoice) => void;
}

/**
 * 官方代充开票手续费支付弹窗：
 * 1 秒实时倒计时、金额明细、可选二维码、支付宝外跳（必要时懒调 POST /invoices/:id/pay-fee）、
 * 每 5 秒轮询 GET /invoices/:id + 手动检查，离开 awaiting_fee_payment 自动关闭并回调。
 */
export function InvoiceFeePayDialog({
  invoice,
  onClose,
  onPaid,
}: InvoiceFeePayDialogProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const { status, reportError } = useRelayAccount();
  const relayOrigin = status?.effectiveOrigin ?? status?.host;
  const open = invoice !== null;

  const [current, setCurrent] = useState<Invoice | null>(invoice);
  const [now, setNow] = useState(() => Date.now());
  const [openingPay, setOpeningPay] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const paidHandledRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setCurrent(invoice);
    setError(null);
    setNow(Date.now());
    paidHandledRef.current = false;
  }, [invoice]);

  const active = current ?? invoice;
  const deadline = active?.feeExpiresAt ? Date.parse(active.feeExpiresAt) : NaN;
  const remainingMs = Number.isFinite(deadline)
    ? Math.max(0, deadline - now)
    : null;
  const expired =
    active?.status === "cancelled" ||
    (remainingMs !== null && remainingMs <= 0 && active?.status === "awaiting_fee_payment");

  // 1 秒倒计时
  useEffect(() => {
    if (!open || !Number.isFinite(deadline) || Date.now() >= deadline) return;
    const timer = window.setInterval(() => {
      const ts = Date.now();
      setNow(ts);
      if (ts >= deadline) window.clearInterval(timer);
    }, COUNTDOWN_TICK_MS);
    return () => window.clearInterval(timer);
  }, [open, deadline]);

  const handleStatusUpdate = useCallback(
    (latest: Invoice) => {
      if (!mountedRef.current) return;
      setCurrent((prev) => ({
        ...latest,
        payUrl: latest.payUrl ?? prev?.payUrl ?? null,
        qrCode: latest.qrCode ?? prev?.qrCode ?? null,
      }));
      if (latest.status !== "awaiting_fee_payment" && !paidHandledRef.current) {
        paidHandledRef.current = true;
        void queryClient.invalidateQueries({ queryKey: invoiceQueryKeys.all });
        if (
          latest.status === "pending" ||
          latest.status === "processing" ||
          latest.status === "issued"
        ) {
          toast.success(
            t("luchikey.invoices.feePay.paidToast", {
              defaultValue: "开票手续费已支付，申请已进入待审核队列",
            }),
          );
          onPaid(latest);
        }
      }
    },
    [onPaid, queryClient, t],
  );

  const checkStatus = useCallback(
    async (manual = false) => {
      if (!active) return;
      if (manual) {
        setChecking(true);
        setError(null);
      }
      try {
        const latest = await invoicesApi.get(active.id);
        handleStatusUpdate(latest);
      } catch (err) {
        if (manual && mountedRef.current) {
          setError(relayErrorMessage(t, err));
          reportError(err);
        }
      } finally {
        if (manual && mountedRef.current) setChecking(false);
      }
    },
    [active, handleStatusUpdate, reportError, t],
  );

  // 5 秒轮询
  useEffect(() => {
    if (!open || !active || active.status !== "awaiting_fee_payment" || expired) {
      return;
    }
    const timer = window.setInterval(() => {
      void checkStatus(false);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [open, active, expired, checkStatus]);

  const openCheckout = async () => {
    if (!active || openingPay) return;
    setOpeningPay(true);
    setError(null);
    try {
      let targetUrl = safePaymentUrl(active.payUrl, relayOrigin);
      if (!targetUrl) {
        const refreshed = await invoicesApi.payFee(active.id);
        if (!mountedRef.current) return;
        setCurrent(refreshed);
        targetUrl = safePaymentUrl(refreshed.payUrl, relayOrigin);
      }
      if (!targetUrl) {
        setError(
          t("luchikey.invoices.feePay.openFailed", {
            defaultValue: "打不开支付页面，请稍后重试",
          }),
        );
        return;
      }
      await settingsApi.openExternal(targetUrl);
    } catch (err) {
      if (mountedRef.current) {
        setError(relayErrorMessage(t, err));
        reportError(err);
      }
    } finally {
      if (mountedRef.current) setOpeningPay(false);
    }
  };

  const feeText = active ? formatCny(active.fee, locale) : "";

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className={NARROW_DIALOG_CLASS}
        data-testid="lk-invoice-fee-pay-dialog"
      >
        <DialogHeading
          icon={Clock}
          tone="amber"
          title={t("luchikey.invoices.feePay.title", {
            defaultValue: "支付开票手续费",
          })}
          description={t("luchikey.invoices.feePay.subtitle", {
            defaultValue: "完成支付宝付款后将自动进入开票审核队列",
          })}
        />

        {active && (
          <div className="flex flex-col items-center gap-3.5 px-7 py-2">
            <div className="lk-panel flex w-full flex-col gap-2 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[13.5px] font-bold text-[var(--lk-ink-1)]">
                  {active.title}
                </span>
                <InvoiceStatusPill status={active.status} />
              </div>
              <span className="lk-num text-[11.5px] text-[var(--lk-ink-3)]">
                {active.invoiceNo}
              </span>
              <dl className="m-0 mt-1 grid grid-cols-[1fr_auto] gap-y-1.5 border-t border-[var(--lk-line)] pt-2 text-[12.5px]">
                <dt className="text-[var(--lk-ink-3)]">
                  {t("luchikey.invoices.feePay.orderAmount", {
                    defaultValue: "订单合计",
                  })}
                </dt>
                <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
                  {formatCny(active.orderAmount, locale)}
                </dd>
                <dt className="text-[var(--lk-ink-3)]">
                  {t("luchikey.invoices.feePay.invoiceAmount", {
                    defaultValue: "票面金额",
                  })}
                </dt>
                <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
                  {formatCny(active.amount, locale)}
                </dd>
                <dt className="font-semibold text-[var(--lk-ink-1)]">
                  {t("luchikey.invoices.feePay.feeAmount", {
                    defaultValue: "需付手续费",
                  })}
                </dt>
                <dd className="lk-num m-0 text-[18px] font-extrabold text-[var(--lk-navy)]">
                  {feeText}
                </dd>
              </dl>
            </div>

            {expired ? (
              <div className="w-full">
                <FormErrorAlert>
                  {t("luchikey.invoices.feePay.expired", {
                    defaultValue: "手续费支付已超时关闭，请重新提交开票申请。",
                  })}
                </FormErrorAlert>
              </div>
            ) : (
              <>
                {remainingMs !== null && (
                  <p
                    role="status"
                    aria-live="polite"
                    className="lk-num m-0 text-[13px] font-semibold text-[var(--lk-status-warn-fg)]"
                  >
                    {t("luchikey.invoices.feePay.countdown", {
                      time: formatInvoiceCountdown(remainingMs),
                      defaultValue: `支付剩余时间 ${formatInvoiceCountdown(remainingMs)}`,
                    })}
                  </p>
                )}

                {active.qrCode && (
                  <QrCode
                    text={active.qrCode}
                    size={196}
                    label={t("luchikey.invoices.feePay.qrLabel", {
                      defaultValue: "支付宝手续费付款码",
                    })}
                  />
                )}

                <PillButton
                  size="lg"
                  fullWidth
                  icon={ExternalLink}
                  loading={openingPay}
                  onClick={() => void openCheckout()}
                >
                  {t("luchikey.invoices.feePay.openAlipay", {
                    fee: feeText,
                    defaultValue: `前往支付宝支付手续费 ${feeText}`,
                  })}
                </PillButton>

                <p className="m-0 text-center text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                  {t("luchikey.invoices.feePay.pollingHint", {
                    defaultValue: "每 5 秒自动同步付款状态，支付完成后自动关闭窗口",
                  })}
                </p>
              </>
            )}

            {error && (
              <div className="w-full">
                <FormErrorAlert>{error}</FormErrorAlert>
              </div>
            )}
          </div>
        )}

        <DialogActions>
          <PillButton variant="muted" onClick={onClose}>
            {t("common.close")}
          </PillButton>
          {active && !expired && active.status === "awaiting_fee_payment" && (
            <PillButton
              variant="outline"
              icon={RefreshCw}
              loading={checking}
              onClick={() => void checkStatus(true)}
            >
              {checking
                ? t("luchikey.invoices.feePay.checking", {
                    defaultValue: "正在查询…",
                  })
                : t("luchikey.invoices.feePay.checkStatus", {
                    defaultValue: "我已支付，检查状态",
                  })}
            </PillButton>
          )}
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
