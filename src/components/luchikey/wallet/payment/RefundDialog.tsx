import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { paymentApi, type PaymentOrder } from "@/lib/api/relayPayment";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { formatPayAmount } from "@/lib/luchikey/payment";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { methodLabel, paymentErrorText } from "./paymentText";

const MAX_REASON_LENGTH = 500;

/** 申请退款：写个原因，提交后等管理员处理 */
export function RefundDialog({
  order,
  onClose,
}: {
  order: PaymentOrder | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const reasonId = useId();
  const errorId = useId();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const activeOrderIdRef = useRef<number | null>(order?.id ?? null);
  activeOrderIdRef.current = order?.id ?? null;
  const orderId = order?.id ?? null;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset draft reason and error when switching orders or closing externally
  useEffect(() => {
    setReason("");
    setError(null);
  }, [orderId]);

  const close = () => {
    setReason("");
    setError(null);
    onClose();
  };

  const submit = async () => {
    if (!order || sending || inFlightRef.current) return;
    const text = reason.trim();
    if (!text) {
      setError(t("luchikey.orders.needReason"));
      return;
    }
    const targetOrderId = order.id;
    inFlightRef.current = true;
    setSending(true);
    const target = captureProfileTarget(queryClient);
    try {
      await paymentApi.requestRefund(targetOrderId, text);
      if (!isSameSessionTarget(queryClient, target)) return;
      toast.success(t("luchikey.orders.refundRequested"));
      await queryClient.invalidateQueries({
        queryKey: ["luchikey-relay", "payment-orders"],
      });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.paymentOrder(targetOrderId),
      });
      if (
        mountedRef.current &&
        isSameSessionTarget(queryClient, target) &&
        activeOrderIdRef.current === targetOrderId
      ) {
        close();
      }
    } catch (err) {
      if (
        !mountedRef.current ||
        !isSameSessionTarget(queryClient, target) ||
        activeOrderIdRef.current !== targetOrderId
      ) {
        return;
      }
      setError(paymentErrorText(t, err));
      reportError(err);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSending(false);
    }
  };

  return (
    <Dialog
      open={order !== null}
      onOpenChange={(open) => !open && !sending && close()}
    >
      <DialogContent className="max-w-[440px]" zIndex="nested">
        <DialogHeading
          icon={Undo2}
          tone="amber"
          title={t("luchikey.orders.refundTitle")}
          description={
            order
              ? t("luchikey.orders.refundHint", {
                  amount: formatUsd(order.amount, i18n.language),
                })
              : ""
          }
        />
        <div className="flex min-h-0 flex-auto flex-col gap-2 overflow-y-auto px-7 py-3">
          {order && (
            <div className="lk-panel rounded-[14px] px-3.5 py-2.5">
              <dl className="m-0 grid grid-cols-[1fr_auto] items-baseline gap-x-4 gap-y-1.5 text-[12.5px]">
                <dt className="text-[var(--lk-ink-3)]">
                  {t("luchikey.orders.refundFacts.orderNo")}
                </dt>
                <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
                  {order.outTradeNo}
                </dd>
                <dt className="text-[var(--lk-ink-3)]">
                  {t("luchikey.orders.refundFacts.paid")}
                </dt>
                <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
                  {`${formatPayAmount(order.payAmount, order.currency, i18n.language)} · ${methodLabel(t, order.paymentType)}`}
                </dd>
                <dt className="text-[var(--lk-ink-3)]">
                  {t("luchikey.orders.refundFacts.credited")}
                </dt>
                <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
                  {formatUsd(order.amount, i18n.language)}
                  {order.bonusAmount > 0 && (
                    <span className="text-[var(--lk-ink-3)]">
                      {" "}
                      (
                      {t("luchikey.pay.paidFacts.bonusIncluded", {
                        amount: formatUsd(order.bonusAmount, i18n.language),
                      })}
                      )
                    </span>
                  )}
                </dd>
                <dt className="text-[var(--lk-ink-3)]">
                  {t("luchikey.orders.refundFacts.createdAt")}
                </dt>
                <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
                  {formatDateTime(order.createdAt, i18n.language)}
                </dd>
              </dl>
            </div>
          )}
          <label
            htmlFor={reasonId}
            className="text-[12.5px] font-semibold text-[var(--lk-ink-2)]"
          >
            {t("luchikey.orders.reason")}
          </label>
          <Textarea
            id={reasonId}
            rows={3}
            maxLength={MAX_REASON_LENGTH}
            disabled={sending}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            placeholder={t("luchikey.orders.refundReasonPlaceholder")}
            className="rounded-[14px]"
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setError(null);
            }}
          />
          {error && <FormErrorAlert id={errorId}>{error}</FormErrorAlert>}
        </div>
        <DialogActions>
          <PillButton variant="muted" disabled={sending} onClick={close}>
            {t("common.cancel")}
          </PillButton>
          <PillButton loading={sending} onClick={() => void submit()}>
            {t("luchikey.orders.submitRefund")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
