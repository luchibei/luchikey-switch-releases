import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ListOrdered, ReceiptText } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  paymentApi,
  type CreatedOrder,
  type PaymentOrder,
} from "@/lib/api/relayPayment";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../../account/queries";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import { isOrderLockedByInvoice } from "../../invoices/invoiceFormat";
import { openInvoicesPage } from "../../invoices/invoiceIntent";
import { useGatewayOrderInvoiceStatus } from "../../invoices/invoiceQueries";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";
import { OrderRow } from "./OrderRow";
import { RefundDialog } from "./RefundDialog";
import { useOrderTicketOpener } from "./useOrderTicketOpener";

const DETAIL_STALE_MS = 10_000;

interface OrderDetailDialogProps {
  /** 要看的订单（数字 id）；null 时关着 */
  orderId: number | null;
  onOpenChange: (open: boolean) => void;
  /** 「继续支付」：调用方先关掉自己，再回到充值对话框的付款这一步 */
  onResume: (order: CreatedOrder) => void;
  /** 有时多放一个「我的订单」 */
  onOpenOrders?: () => void;
  /** 关完后的焦点（不是 DialogTrigger 打开的：调用方把焦点还给点开它的按钮，见 useReturnFocus） */
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * 按 id 打开一笔订单（券卡、使用记录里只有数字订单号，「我的订单」里是 out_trade_no，对不上）。
 * 直接复用订单列表的那一行：状态、待核对提示、券的减免和加赠、可复制的订单号、继续支付、
 * 取消（券会退回）、工单。退款仍在「我的订单」里办。
 */
export function OrderDetailDialog({
  orderId,
  onOpenChange,
  onResume,
  onOpenOrders,
  onCloseAutoFocus,
}: OrderDetailDialogProps) {
  const { t } = useTranslation();
  const open = orderId !== null;
  // 关的动画里标题还写着刚才那一单（不闪成「订单 #」）
  const shownIdRef = useRef(orderId);
  if (orderId !== null) shownIdRef.current = orderId;
  const [cancellingCount, setCancellingCount] = useState(0);
  const handleCancellingChange = useCallback((busy: boolean) => {
    setCancellingCount((n) => Math.max(0, n + (busy ? 1 : -1)));
  }, []);
  const handleOpenChange = (next: boolean) => {
    if (!next && cancellingCount > 0) return;
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-[560px]"
        data-testid="lk-order-detail-dialog"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeading
          icon={ReceiptText}
          tone="blue"
          title={t("luchikey.coupons.orderDetail.title", {
            id: shownIdRef.current ?? "",
          })}
          description={t("luchikey.coupons.orderDetail.subtitle")}
        />
        {orderId !== null && (
          <OrderDetailBody
            orderId={orderId}
            onResume={onResume}
            onClose={() => onOpenChange(false)}
            onCancellingChange={handleCancellingChange}
          />
        )}
        <DialogActions>
          <PillButton
            variant="muted"
            disabled={cancellingCount > 0}
            onClick={() => handleOpenChange(false)}
          >
            {t("common.close")}
          </PillButton>
          {onOpenOrders && (
            <PillButton
              variant="outline"
              icon={ListOrdered}
              disabled={cancellingCount > 0}
              onClick={onOpenOrders}
            >
              {t("luchikey.coupons.orderDetail.openOrders")}
            </PillButton>
          )}
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

function OrderDetailBody({
  orderId,
  onResume,
  onClose,
  onCancellingChange,
}: {
  orderId: number;
  onResume: (order: CreatedOrder) => void;
  onClose: () => void;
  onCancellingChange: (busy: boolean) => void;
}) {
  const signedIn = useRelaySignedIn();
  const { status } = useRelayAccount();
  const consoleOrigin = status?.effectiveOrigin ?? status?.host;
  const onTicket = useOrderTicketOpener(onClose);
  const [refunding, setRefunding] = useState<PaymentOrder | null>(null);
  // 和付款这一步共用一个 key（那边带轮询）；这里只读，不加轮询
  const detail = useQuery({
    queryKey: relayQueryKeys.paymentOrder(orderId),
    queryFn: () =>
      consoleOrigin
        ? paymentApi.order(orderId, consoleOrigin)
        : paymentApi.order(orderId),
    enabled: signedIn,
    staleTime: DETAIL_STALE_MS,
    retry: retryTransient,
  });
  const order = detail.data;
  const mayRefund =
    Boolean(order) &&
    order!.orderType === "balance" &&
    order!.status.toUpperCase() === "COMPLETED" &&
    order!.providerInstanceId !== null;
  const refundable = useQuery({
    queryKey: relayQueryKeys.refundProviders,
    queryFn: () => paymentApi.refundProviders(),
    staleTime: 5 * 60_000,
    enabled: signedIn && mayRefund,
    retry: false,
  });
  const isCompletedNonFee =
    Boolean(order) &&
    order!.status.toUpperCase() === "COMPLETED" &&
    order!.orderType !== "invoice_fee";
  const invoiceStatusQuery = useGatewayOrderInvoiceStatus(
    isCompletedNonFee ? [orderId] : [],
    signedIn && isCompletedNonFee,
  );
  const invoiceInfo =
    invoiceStatusQuery.data?.items?.find((item) => item.id === orderId) ?? null;
  const canRefund =
    mayRefund &&
    invoiceStatusQuery.isSuccess &&
    !isOrderLockedByInvoice(invoiceInfo) &&
    (refundable.data ?? []).includes(order!.providerInstanceId!);
  return (
    <div className="flex max-h-[min(56vh,480px)] flex-col gap-3 overflow-y-auto px-7 py-2">
      {order ? (
        <>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            <OrderRow
              order={order}
              canRefund={canRefund}
              invoiceInfo={invoiceInfo}
              onOpenInvoices={(payload) => {
                onClose();
                openInvoicesPage(payload);
              }}
              onResume={onResume}
              onRefund={() => setRefunding(order)}
              onTicket={onTicket ? (kind) => onTicket(order, kind) : null}
              onCancellingChange={onCancellingChange}
            />
          </ul>
          <RefundDialog order={refunding} onClose={() => setRefunding(null)} />
        </>
      ) : detail.isError ? (
        <DetailError
          orderId={orderId}
          error={detail.error}
          retrying={detail.isFetching}
          onRetry={() => void detail.refetch()}
        />
      ) : (
        <div
          aria-hidden="true"
          className="h-[64px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
        />
      )}
    </div>
  );
}

/** 找不到（不是这个账号的单）只说一句；其他错误给重试和联系客服 */
function DetailError({
  orderId,
  error,
  retrying,
  onRetry,
}: {
  orderId: number;
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const missing =
    isRelayError(error) &&
    (error.kind === "notFound" || error.kind === "forbidden");
  if (missing) {
    return (
      <FormErrorAlert>
        {t("luchikey.coupons.orderDetail.notFound", { id: orderId })}
      </FormErrorAlert>
    );
  }
  const text = t("luchikey.coupons.orderDetail.loadFailed", {
    error: relayErrorMessage(t, error),
  });
  return (
    <div className="flex flex-col gap-1.5">
      <FormErrorAlert>{text}</FormErrorAlert>
      <div className="flex flex-wrap items-center gap-3">
        <PillButton
          size="sm"
          variant="outline"
          loading={retrying}
          onClick={onRetry}
        >
          {t("common.retry")}
        </PillButton>
        <ContactSupportLink
          topic={t("luchikey.coupons.orderDetail.title", { id: orderId })}
          detail={text}
        />
      </div>
    </div>
  );
}
