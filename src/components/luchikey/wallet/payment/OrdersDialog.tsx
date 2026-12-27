import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { CircleDollarSign, ListOrdered } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { InvoiceOrder } from "@/lib/api/relayInvoices";
import {
  paymentApi,
  type CreatedOrder,
  type PaymentOrder,
} from "@/lib/api/relayPayment";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { subscribeWindowFocus } from "@/lib/windowActivity";
import { isOrderLockedByInvoice } from "../../invoices/invoiceFormat";
import {
  openInvoicesPage,
  type InvoiceDeepLink,
} from "../../invoices/invoiceIntent";
import { useGatewayOrderInvoiceStatus } from "../../invoices/invoiceQueries";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";
import type { OrderTicketKind } from "../../support/ticketDraft";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../../account/queries";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  cleanOrderSearchKeyword,
  OrderFilterBar,
  readOrderFilter,
  saveOrderFilter,
  type OrderFilter,
} from "./OrderFilterBar";
import { OrderRow } from "./OrderRow";
import { RefundDialog } from "./RefundDialog";
import { ShopOrdersTab } from "./ShopOrdersTab";
import { useOrderTicketOpener } from "./useOrderTicketOpener";
import { useTopUpState } from "./useTopUpState";

const PAGE_SIZE = 20;
const FOCUS_REFETCH_THROTTLE_MS = 15_000;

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
  const { t } = useTranslation();
  // 网关关了在线支付或余额直充：不放「充值」
  const balanceDisabled = useTopUpState() !== "available";
  // 开工单：关掉订单，进应用里的「提交工单」（见 useOrderTicketOpener）
  const openTicket = useOrderTicketOpener(() => onOpenChange(false));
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
            onClose={() => handleOpenChange(false)}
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
  onClose,
  onTicket,
  onCancellingChange,
}: Pick<OrdersDialogProps, "onResume" | "onTopUp"> & {
  balanceDisabled: boolean;
  onClose: () => void;
  /** 开工单（网关没开工单时 null，不显示按钮） */
  onTicket: ((order: PaymentOrder, kind: OrderTicketKind) => void) | null;
  onCancellingChange: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const [sourceTab, setSourceTab] = useState<"gateway" | "shop">("gateway");
  const [filter, setFilter] = useState<OrderFilter>(readOrderFilter);
  const [keywordInput, setKeywordInput] = useState("");
  const [keyword, setKeyword] = useState("");
  useEffect(() => {
    const trimmed = cleanOrderSearchKeyword(keywordInput);
    const timer = window.setTimeout(() => setKeyword(trimmed), 300);
    return () => window.clearTimeout(timer);
  }, [keywordInput]);
  const [refunding, setRefunding] = useState<PaymentOrder | null>(null);
  const signedIn = useRelaySignedIn();
  const { status } = useRelayAccount();
  const consoleOrigin = status?.effectiveOrigin ?? status?.host;
  const orders = useInfiniteQuery({
    queryKey: keyword
      ? [...relayQueryKeys.paymentOrders(filter), keyword]
      : relayQueryKeys.paymentOrders(filter),
    queryFn: ({ pageParam }) => {
      const params = {
        page: pageParam,
        pageSize: PAGE_SIZE,
        status: filter || undefined,
        ...(keyword ? { keyword } : {}),
      };
      return consoleOrigin
        ? paymentApi.myOrders(params, consoleOrigin)
        : paymentApi.myOrders(params);
    },
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page < last.pages ? last.page + 1 : undefined,
    enabled: signedIn && sourceTab === "gateway",
    staleTime: 20_000,
    retry: retryTransient,
  });
  const refundable = useQuery({
    queryKey: relayQueryKeys.refundProviders,
    queryFn: () => paymentApi.refundProviders(),
    staleTime: 5 * 60_000,
    enabled: signedIn && sourceTab === "gateway",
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

  const completedOrderIds = useMemo(
    () =>
      items
        .filter(
          (o) =>
            o.status.toUpperCase() === "COMPLETED" &&
            o.orderType !== "invoice_fee",
        )
        .map((o) => o.id),
    [items],
  );
  const invoiceStatusQuery = useGatewayOrderInvoiceStatus(
    completedOrderIds,
    sourceTab === "gateway" && completedOrderIds.length > 0,
  );
  const invoiceByOrderId = useMemo(() => {
    const map = new Map<number, InvoiceOrder>();
    for (const invOrder of invoiceStatusQuery.data?.items ?? []) {
      map.set(invOrder.id, invOrder);
    }
    return map;
  }, [invoiceStatusQuery.data?.items]);
  const coveredInvoiceOrderIds = useMemo(
    () => new Set<number>(invoiceStatusQuery.data?.coveredIds ?? []),
    [invoiceStatusQuery.data?.coveredIds],
  );
  const hasPartialInvoiceFailure =
    (invoiceStatusQuery.data?.failedIds?.length ?? 0) > 0;
  const invoiceStatusFailed =
    invoiceStatusQuery.isError || hasPartialInvoiceFailure;

  const lastFocusRefetchRef = useRef(0);
  const ordersRefetchRef = useRef(orders.refetch);
  ordersRefetchRef.current = orders.refetch;
  const refundableRefetchRef = useRef(refundable.refetch);
  refundableRefetchRef.current = refundable.refetch;
  const invoiceRefetchRef = useRef(invoiceStatusQuery.refetch);
  invoiceRefetchRef.current = invoiceStatusQuery.refetch;
  const completedCountRef = useRef(completedOrderIds.length);
  completedCountRef.current = completedOrderIds.length;
  useEffect(() => {
    if (!signedIn || sourceTab !== "gateway") return;
    lastFocusRefetchRef.current = Date.now();
    return subscribeWindowFocus(() => {
      const now = Date.now();
      if (now - lastFocusRefetchRef.current < FOCUS_REFETCH_THROTTLE_MS) return;
      lastFocusRefetchRef.current = now;
      void ordersRefetchRef.current();
      void refundableRefetchRef.current();
      if (completedCountRef.current > 0) {
        void invoiceRefetchRef.current();
      }
    });
  }, [signedIn, sourceTab]);

  const handleOpenInvoices = useCallback(
    (payload?: InvoiceDeepLink) => {
      onClose();
      openInvoicesPage(payload);
    },
    [onClose],
  );

  const choose = (next: OrderFilter) => {
    setFilter(next);
    saveOrderFilter(next);
  };
  const refreshing = orders.isFetching && !orders.isFetchingNextPage;

  return (
    <div className="flex max-h-[min(60vh,520px)] flex-col gap-3 overflow-y-auto px-7 py-2">
      <SegmentedSwitch
        ariaLabel={t("luchikey.shopOrders.tabsLabel", {
          defaultValue: "订单来源",
        })}
        value={sourceTab}
        onChange={setSourceTab}
        fullWidth
        options={[
          {
            value: "gateway",
            label: t("luchikey.shopOrders.tabGateway", {
              defaultValue: "站内订单",
            }),
          },
          {
            value: "shop",
            label: t("luchikey.shopOrders.tabShop", {
              defaultValue: "商店订单",
            }),
          },
        ]}
      />
      {sourceTab === "shop" ? (
        <ShopOrdersTab onClose={onClose} />
      ) : (
        <>
          <OrderFilterBar
            filter={filter}
            onFilterChange={choose}
            keyword={keywordInput}
            onKeywordChange={setKeywordInput}
            refreshing={refreshing}
            onRefresh={() => {
              void orders.refetch();
              void refundable.refetch();
              if (completedOrderIds.length > 0) {
                void invoiceStatusQuery.refetch();
              }
            }}
          />
          {(refundable.isError || invoiceStatusFailed) &&
            completedOrderIds.length > 0 && (
              <div
                role="status"
                data-testid="lk-refund-eligibility-error"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12px] leading-[17px] text-[var(--lk-status-warn-fg)]"
              >
                <span>
                  {refundable.isError
                    ? t("luchikey.walletMoney.ordersExtra.refundCheckFailed")
                    : t(
                        "luchikey.walletMoney.ordersExtra.invoiceStatusCheckFailed",
                        {
                          defaultValue:
                            "开票状态查询失败，为避免重复退款已暂缓退款按钮，请重试。",
                        },
                      )}
                </span>
                <PillButton
                  size="sm"
                  variant="outline"
                  loading={
                    refundable.isFetching || invoiceStatusQuery.isFetching
                  }
                  onClick={() => {
                    if (refundable.isError) void refundable.refetch();
                    if (invoiceStatusFailed) {
                      void invoiceStatusQuery.refetch();
                    }
                  }}
                >
                  {t("luchikey.walletMoney.ordersExtra.refundCheckRetry")}
                </PillButton>
              </div>
            )}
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
                {keyword
                  ? t("luchikey.walletMoney.ordersExtra.emptySearch", {
                      keyword,
                    })
                  : filter
                    ? t("luchikey.orders.emptyFiltered", {
                        status: t(`luchikey.coupons.orders.status.${filter}`),
                      })
                    : t("luchikey.orders.empty")}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {!balanceDisabled && !keyword && (
                  <PillButton
                    variant="soft"
                    icon={CircleDollarSign}
                    onClick={onTopUp}
                  >
                    {t("luchikey.orders.topUp")}
                  </PillButton>
                )}
                {keyword && (
                  <PillButton
                    variant="link"
                    onClick={() => {
                      setKeywordInput("");
                      setKeyword("");
                    }}
                  >
                    {t("luchikey.walletMoney.ordersExtra.clearSearch")}
                  </PillButton>
                )}
                {filter && (
                  <PillButton variant="link" onClick={() => choose("")}>
                    {t("luchikey.orders.showAll")}
                  </PillButton>
                )}
              </div>
            </div>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {items.map((order) => (
                <OrderRow
                  key={order.id}
                  order={order}
                  invoiceInfo={invoiceByOrderId.get(order.id) ?? null}
                  onOpenInvoices={handleOpenInvoices}
                  // 和网页控制台一样：只有「已完成」的余额充值、渠道允许自助退款且开票状态查询成功确认未开票/无在途开票时才能申请（invoice_fee 严禁直接退款）
                  canRefund={
                    order.orderType === "balance" &&
                    order.status.toUpperCase() === "COMPLETED" &&
                    order.providerInstanceId !== null &&
                    invoiceStatusQuery.isSuccess &&
                    coveredInvoiceOrderIds.has(order.id) &&
                    !isOrderLockedByInvoice(invoiceByOrderId.get(order.id)) &&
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
        </>
      )}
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
