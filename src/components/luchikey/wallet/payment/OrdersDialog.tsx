import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { CircleDollarSign, ListOrdered } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  paymentApi,
  type CreatedOrder,
  type PaymentOrder,
} from "@/lib/api/relayPayment";
import { formatPayAmount } from "@/lib/luchikey/payment";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { useSupportCenter } from "../../support/SupportCenter";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";
import {
  draftFromOrder,
  type OrderTicketKind,
} from "../../support/ticketDraft";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../../account/queries";
import { OrderRow } from "./OrderRow";
import { methodLabel } from "./paymentText";
import { RefundDialog } from "./RefundDialog";
import { useTopUpState } from "./useTopUpState";

const PAGE_SIZE = 20;
/** 状态筛选：全部、待支付、已完成（选择记在本机） */
const FILTERS = ["", "PENDING", "COMPLETED"] as const;
type OrderFilter = (typeof FILTERS)[number];
const FILTER_KEY = "luchikey-orders-filter";

function readFilter(): OrderFilter {
  try {
    const saved = localStorage.getItem(FILTER_KEY);
    return (FILTERS as readonly string[]).includes(saved ?? "")
      ? (saved as OrderFilter)
      : "";
  } catch {
    return "";
  }
}

interface OrdersDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 「继续支付」：回到充值对话框的付款这一步 */
  onResume: (order: CreatedOrder) => void;
  onTopUp: () => void;
}

/**
 * 我的订单（原生）：充值记录和状态（和网关的状态一一对应：已付款、入账中、部分退款……）；
 * 待支付的能继续付（二维码 / 地址记在本机，没有时用网关给的付款页）或取消，能退的已完成订单
 * 可以申请退款（管理员处理）。订单号点一下就复制；出错时能直接联系客服。
 */
export function OrdersDialog({
  open,
  onOpenChange,
  onResume,
  onTopUp,
}: OrdersDialogProps) {
  const { t, i18n } = useTranslation();
  const support = useSupportCenter();
  // 网关关了在线支付或余额直充：不放「充值」
  const balanceDisabled = useTopUpState() !== "available";
  // 开工单：关掉订单，进应用里的「提交工单」，订单号、金额、付款方式都预先填好；
  // 开哪种是那一行按钮上写的那种（orderTicketKind 定的）
  const openTicket = support.enabled
    ? (order: PaymentOrder, kind: OrderTicketKind) => {
        const draft = draftFromOrder(t, order, kind, {
          method: methodLabel(t, order.paymentType),
          amount: formatPayAmount(
            order.payAmount,
            order.currency,
            i18n.language,
          ),
        });
        onOpenChange(false);
        support.openTickets(draft);
      }
    : null;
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
      <DialogContent className="max-w-[600px]" data-testid="lk-orders-dialog">
        <DialogHeading
          icon={ListOrdered}
          tone="blue"
          title={t("luchikey.orders.title")}
          description={t("luchikey.orders.subtitle")}
        />
        {open && (
          <OrdersBody
            balanceDisabled={balanceDisabled}
            onResume={onResume}
            onTopUp={onTopUp}
            onTicket={openTicket}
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
          {!balanceDisabled && (
            <PillButton icon={CircleDollarSign} onClick={onTopUp}>
              {t("luchikey.orders.topUp")}
            </PillButton>
          )}
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

function OrdersBody({
  balanceDisabled,
  onResume,
  onTopUp,
  onTicket,
  onCancellingChange,
}: Pick<OrdersDialogProps, "onResume" | "onTopUp"> & {
  balanceDisabled: boolean;
  /** 开工单（网关没开工单时 null，不显示按钮） */
  onTicket: ((order: PaymentOrder, kind: OrderTicketKind) => void) | null;
  onCancellingChange: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<OrderFilter>(readFilter);
  const [refunding, setRefunding] = useState<PaymentOrder | null>(null);
  const signedIn = useRelaySignedIn();
  const orders = useInfiniteQuery({
    queryKey: relayQueryKeys.paymentOrders(filter),
    queryFn: ({ pageParam }) =>
      paymentApi.myOrders({
        page: pageParam,
        pageSize: PAGE_SIZE,
        status: filter || undefined,
      }),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page < last.pages ? last.page + 1 : undefined,
    enabled: signedIn,
    staleTime: 20_000,
    retry: retryTransient,
  });
  const refundable = useQuery({
    queryKey: relayQueryKeys.refundProviders,
    queryFn: () => paymentApi.refundProviders(),
    staleTime: 5 * 60_000,
    enabled: signedIn,
    retry: false,
  });
  const items = useMemo(() => {
    const seen = new Set<number>();
    const list: PaymentOrder[] = [];
    for (const page of orders.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        list.push(item);
      }
    }
    return list;
  }, [orders.data?.pages]);
  const choose = (next: OrderFilter) => {
    setFilter(next);
    try {
      localStorage.setItem(FILTER_KEY, next);
    } catch {
      // 记不住只是下次回到「全部」
    }
  };

  return (
    <div className="flex max-h-[min(60vh,520px)] flex-col gap-3 overflow-y-auto px-7 py-2">
      <div
        role="group"
        aria-label={t("luchikey.orders.filter")}
        className="flex gap-1.5"
      >
        {FILTERS.map((value) => (
          <button
            key={value || "all"}
            type="button"
            aria-pressed={filter === value}
            onClick={() => choose(value)}
            className={cn(
              "h-8 rounded-full px-3.5 text-[12.5px] font-bold motion-safe:transition-colors",
              filter === value
                ? "bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
                : "bg-[var(--lk-fill)] text-[var(--lk-ink-2)] hover:bg-[var(--lk-fill-hover)]",
            )}
          >
            {t(`luchikey.orders.filters.${value || "all"}`)}
          </button>
        ))}
      </div>
      {orders.isError && items.length === 0 ? (
        <LoadError
          error={orders.error}
          retrying={orders.isFetching}
          onRetry={() => void orders.refetch()}
        />
      ) : orders.isLoading ? (
        <div aria-hidden="true" className="flex flex-col gap-2">
          {[0, 1, 2].map((index) => (
            <div
              key={index}
              className="h-[64px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-6 text-center">
          <p className="m-0 text-[13px] text-[var(--lk-ink-3)]">
            {t("luchikey.orders.empty")}
          </p>
          {!balanceDisabled && (
            <PillButton
              variant="soft"
              icon={CircleDollarSign}
              onClick={onTopUp}
            >
              {t("luchikey.orders.topUp")}
            </PillButton>
          )}
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((order) => (
            <OrderRow
              key={order.id}
              order={order}
              // 和网页控制台一样：只有「已完成」的余额充值、渠道允许自助退款时才能申请
              canRefund={
                order.orderType === "balance" &&
                order.status.toUpperCase() === "COMPLETED" &&
                order.providerInstanceId !== null &&
                (refundable.data ?? []).includes(order.providerInstanceId)
              }
              onResume={onResume}
              onRefund={() => setRefunding(order)}
              onTicket={onTicket ? (kind) => onTicket(order, kind) : null}
              onCancellingChange={onCancellingChange}
            />
          ))}
        </ul>
      )}
      {orders.isError && items.length > 0 && (
        <LoadError
          error={orders.error}
          retrying={orders.isFetchingNextPage || orders.isFetching}
          onRetry={() =>
            void (orders.isFetchNextPageError
              ? orders.fetchNextPage()
              : orders.refetch())
          }
        />
      )}
      {orders.hasNextPage && (
        <PillButton
          variant="link"
          className="self-center"
          loading={orders.isFetchingNextPage}
          onClick={() => void orders.fetchNextPage()}
        >
          {t("luchikey.orders.more")}
        </PillButton>
      )}
      <RefundDialog order={refunding} onClose={() => setRefunding(null)} />
    </div>
  );
}

/** 订单没加载出来：原因、重试，和联系客服（带上错误） */
function LoadError({
  error,
  retrying,
  onRetry,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const text = t("luchikey.orders.loadFailed", {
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
        <ContactSupportLink topic={t("luchikey.orders.title")} detail={text} />
      </div>
    </div>
  );
}
