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
import { formatUsd } from "@/lib/luchikey/format";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { paymentErrorText } from "./paymentText";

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
  const { reportError } = useRelayAccount();
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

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
    inFlightRef.current = true;
    setSending(true);
    const target = captureProfileTarget(queryClient);
    try {
      await paymentApi.requestRefund(order.id, text);
      if (!isSameSessionTarget(queryClient, target)) return;
      toast.success(t("luchikey.orders.refundRequested"));
      await queryClient.invalidateQueries({
        queryKey: ["luchikey-relay", "payment-orders"],
      });
      if (mountedRef.current && isSameSessionTarget(queryClient, target)) {
        close();
      }
    } catch (err) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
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
        <div className="flex flex-col gap-2 px-7 py-3">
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
            className="rounded-[14px]"
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setError(null);
            }}
          />
          {error && <FormErrorAlert>{error}</FormErrorAlert>}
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
