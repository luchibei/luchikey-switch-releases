import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Copy,
  ExternalLink,
  SendHorizontal,
  TriangleAlert,
} from "lucide-react";
import {
  FIELD_CLASS,
  FormErrorAlert,
  isImeComposing,
  PillButton,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import {
  paymentApi,
  type BinancePayDetails,
  type CreatedOrder,
  type OkxPayDetails,
  type PaymentOrder,
} from "@/lib/api/relayPayment";
import { settingsApi } from "@/lib/api/settings";
import { orderPhase } from "@/lib/luchikey/payment";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { refreshAfterOrderPaid } from "./orderRefresh";
import { QrCode } from "./QrCode";
import { paymentErrorText } from "./paymentText";

const BINANCE_QR_RE = /^https:\/\/app\.binance\.com\/uni-qr\/[^\s]+$/;
const BINANCE_ORDER_ID_RE = /^[0-9]{6,32}$/;

/** 仅允许官方 Binance App 收款码深链，防止非预期协议或跳转 */
export function isSafeBinanceReceiveLink(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return BINANCE_QR_RE.test(trimmed) ? trimmed : null;
}

/** 币安转账回执订单号：6–32 位纯数字 */
export function isValidBinanceOrderId(raw: string): boolean {
  return BINANCE_ORDER_ID_RE.test(raw.trim());
}

function CopyableRow({
  label,
  value,
  displayValue,
  highlight = false,
}: {
  label: string;
  value: string;
  displayValue?: string;
  highlight?: boolean;
}) {
  const { t } = useTranslation();
  const feedback = useCopyFeedback();
  return (
    <div className="flex items-center justify-between gap-2 rounded-[14px] bg-[var(--lk-fill)] px-3.5 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[11.5px] font-medium leading-4 text-[var(--lk-ink-3)]">
          {label}
        </span>
        <span
          className={
            highlight
              ? "lk-num truncate font-mono text-[16px] font-extrabold leading-6 text-[var(--lk-ink-1)]"
              : "lk-num truncate font-mono text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]"
          }
        >
          {displayValue ?? value}
        </span>
      </div>
      <PillButton
        size="sm"
        variant="outline"
        icon={feedback.copied ? Check : Copy}
        onClick={() =>
          void feedback.copy(value, {
            successMessage: t("luchikey.affiliate.copy") + " ✓",
            errorMessage: t("luchikey.affiliate.copyFailed"),
          })
        }
      >
        {t("luchikey.affiliate.copy")}
      </PillButton>
    </div>
  );
}

/**
 * 币安 / 欧易 UID 站内直转详情：精确 USDT 金额、收款 UID、订单参考号、币安收款二维码与回执单号核验。
 */
export function UidTransferDetails({
  order,
  details,
  isBinance,
  loading = false,
  allowClaim = true,
  consoleUrl = null,
  onClaimed,
}: {
  order: CreatedOrder;
  details: BinancePayDetails | OkxPayDetails | null;
  isBinance: boolean;
  loading?: boolean;
  allowClaim?: boolean;
  consoleUrl?: string | null;
  onClaimed?: (updated: PaymentOrder) => void;
}) {
  const { t } = useTranslation();
  const safeReceiveLink =
    isBinance && details && "receiveLink" in details
      ? isSafeBinanceReceiveLink(details.receiveLink)
      : null;

  return (
    <div
      data-testid="lk-uid-transfer-details"
      className="flex w-full flex-col gap-2.5"
    >
      {!details ? (
        <div className="flex flex-col items-center gap-2 rounded-[16px] bg-[var(--lk-fill)] px-4 py-4 text-center">
          <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
            {loading
              ? t("luchikey.walletMoney.uidPay.loadingDetails")
              : t("luchikey.pay.noInstructions")}
          </p>
          {consoleUrl && (
            <PillButton
              size="sm"
              variant="outline"
              icon={ExternalLink}
              onClick={() =>
                void settingsApi.openExternal(consoleUrl).catch((err) => {
                  toast.error(paymentErrorText(t, err));
                })
              }
            >
              {t("luchikey.walletMoney.uidPay.openInConsole")}
            </PillButton>
          )}
        </div>
      ) : (
        <>
          <p className="m-0 flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12px] leading-[17px] text-[var(--lk-status-warn-fg)]">
            <TriangleAlert
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0"
            />
            <span>{t("luchikey.walletMoney.uidPay.amountWarning")}</span>
          </p>

          <CopyableRow
            label={t("luchikey.walletMoney.uidPay.exactAmount")}
            value={details.exactAmount}
            displayValue={`${details.exactAmount} USDT`}
            highlight
          />
          <CopyableRow
            label={t("luchikey.walletMoney.uidPay.receiverUid")}
            value={details.receiverId}
          />
          {details.reference && (
            <CopyableRow
              label={t("luchikey.walletMoney.uidPay.reference")}
              value={details.reference}
            />
          )}

          {safeReceiveLink && (
            <div className="flex flex-col items-center gap-2 rounded-[16px] bg-[var(--lk-fill)] px-4 py-3">
              <QrCode
                text={safeReceiveLink}
                size={168}
                label={t("luchikey.walletMoney.uidPay.scanQr")}
              />
              <span className="text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                {t("luchikey.walletMoney.uidPay.scanQr")}
              </span>
              <PillButton
                size="sm"
                variant="outline"
                icon={ExternalLink}
                onClick={() =>
                  void settingsApi
                    .openExternal(safeReceiveLink)
                    .catch((err) => {
                      toast.error(paymentErrorText(t, err));
                    })
                }
              >
                {t("luchikey.walletMoney.uidPay.openBinanceApp")}
              </PillButton>
            </div>
          )}

          {isBinance && allowClaim && (
            <BinanceClaimForm order={order} onClaimed={onClaimed} />
          )}

          {consoleUrl && (
            <div className="flex justify-center pt-0.5">
              <PillButton
                size="sm"
                variant="link"
                icon={ExternalLink}
                onClick={() =>
                  void settingsApi.openExternal(consoleUrl).catch((err) => {
                    toast.error(paymentErrorText(t, err));
                  })
                }
              >
                {t("luchikey.walletMoney.uidPay.openInConsole")}
              </PillButton>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * 币安转账回执核验表单：允许在 PENDING / EXPIRED / CANCELLED 状态提交 6–32 位币安订单号。
 */
export function BinanceClaimForm({
  order,
  defaultOpen = false,
  onClaimed,
}: {
  order: CreatedOrder;
  defaultOpen?: boolean;
  onClaimed?: (updated: PaymentOrder) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { status, reportError } = useRelayAccount();
  const consoleOrigin = status?.effectiveOrigin ?? status?.host;
  const [receiptId, setReceiptId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const activeOrderIdRef = useRef(order.orderId);
  activeOrderIdRef.current = order.orderId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const submit = async () => {
    if (inFlightRef.current || submitting) return;
    const trimmed = receiptId.trim();
    if (!isValidBinanceOrderId(trimmed)) {
      setError(t("luchikey.walletMoney.uidPay.claimInvalid"));
      return;
    }
    const targetOrderId = order.orderId;
    const target = captureProfileTarget(queryClient);
    inFlightRef.current = true;
    setError(null);
    setSubmitting(true);
    try {
      const updated = await paymentApi.binanceClaim(
        targetOrderId,
        trimmed,
        consoleOrigin,
      );
      if (!isSameSessionTarget(queryClient, target)) return;
      queryClient.setQueryData(
        relayQueryKeys.paymentOrder(targetOrderId),
        updated,
      );
      void queryClient.invalidateQueries({
        queryKey: ["luchikey-relay", "payment-orders"],
      });
      if (orderPhase(updated.status) === "paid") {
        refreshAfterOrderPaid(queryClient, updated);
      }
      toast.success(t("luchikey.walletMoney.uidPay.claimSuccess"));
      if (mountedRef.current && activeOrderIdRef.current === targetOrderId) {
        setReceiptId("");
        onClaimed?.(updated);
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
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <details
      open={defaultOpen}
      data-testid="lk-binance-claim-form"
      className="rounded-[14px] border border-[var(--lk-line)] bg-[var(--lk-page)] px-3.5 py-2.5"
    >
      <summary className="cursor-pointer select-none text-[12.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
        {t("luchikey.walletMoney.uidPay.claimToggle")}
      </summary>
      <div className="mt-2.5 flex flex-col gap-2">
        <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
          {t("luchikey.walletMoney.uidPay.claimHint")}
        </p>
        <div className="flex items-center gap-2">
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={receiptId}
            disabled={submitting}
            onChange={(event) => {
              setReceiptId(event.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                void submit();
              }
            }}
            placeholder={t("luchikey.walletMoney.uidPay.claimPlaceholder")}
            aria-label={t("luchikey.walletMoney.uidPay.claimPlaceholder")}
            className={`${FIELD_CLASS} lk-num h-9 flex-1 font-mono text-[13px]`}
          />
          <PillButton
            size="sm"
            variant="primary"
            icon={SendHorizontal}
            loading={submitting}
            disabled={submitting || !receiptId.trim()}
            onClick={() => void submit()}
          >
            {t("luchikey.walletMoney.uidPay.claimSubmit")}
          </PillButton>
        </div>
        {error && <FormErrorAlert>{error}</FormErrorAlert>}
      </div>
    </details>
  );
}
