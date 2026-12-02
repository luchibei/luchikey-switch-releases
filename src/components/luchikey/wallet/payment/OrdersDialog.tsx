import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { CircleDollarSign, LifeBuoy, ListOrdered, Undo2 } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  PillButton,
  StatusPill,
  type StatusTone,
} from "@/components/luchikey/kit";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import type { RelayAccountStatus } from "@/lib/api/relayAccount";
import {
  paymentApi,
  type CreatedOrder,
  type PaymentOrder,
} from "@/lib/api/relayPayment";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import {
  formatPayAmount,
  isCrediting,
  isCryptoMethod,
  orderPhase,
  type OrderPhase,
} from "@/lib/luchikey/payment";
import { forgetPayment, recallPayment } from "@/lib/luchikey/paymentStore";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { useSupportCenter } from "../../support/SupportCenter";
import {
  draftFromOrder,
  type OrderTicketKind,
} from "../../support/ticketDraft";
import {
  relayQueryKeys,
  retryTransient,
  usePublicSettings,
  useRelaySignedIn,
} from "../../account/queries";
import { MethodBadge } from "./MethodBadge";
import { methodLabel, paymentErrorText } from "./paymentText";

const PAGE_SIZE = 20;
/** 状态筛选：全部、待支付、已完成（选择记在本机） */
const FILTERS = ["", "PENDING", "COMPLETED"] as const;
type OrderFilter = (typeof FILTERS)[number];
const FILTER_KEY = "luchikey-orders-filter";
const MAX_REASON_LENGTH = 500;

const PHASE_TONE: Record<OrderPhase, StatusTone> = {
  paid: "ok",
  pending: "info",
  expired: "off",
  cancelled: "off",
  failed: "exhausted",
  refunding: "warn",
  refunded: "off",
  refundFailed: "exhausted",
};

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
 * 我的订单（原生）：充值记录和状态；待支付的能继续付（二维码 / 地址记在本机）或取消，
 * 能退的已完成订单可以申请退款（管理员处理）。
 */
export function OrdersDialog({
  open,
  onOpenChange,
  onResume,
  onTopUp,
}: OrdersDialogProps) {
  const { t, i18n } = useTranslation();
  const support = useSupportCenter();
  const balanceDisabled = Boolean(
    usePublicSettings().data?.paymentBalanceDisabled,
  );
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
        <FormErrorAlert>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {t("luchikey.orders.loadFailed", {
                error: relayErrorMessage(t, orders.error),
              })}
            </span>
            <PillButton
              size="sm"
              variant="outline"
              loading={orders.isFetching}
              onClick={() => void orders.refetch()}
            >
              {t("common.retry")}
            </PillButton>
          </div>
        </FormErrorAlert>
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
        <FormErrorAlert>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {t("luchikey.orders.loadFailed", {
                error: relayErrorMessage(t, orders.error),
              })}
            </span>
            <PillButton
              size="sm"
              variant="outline"
              loading={orders.isFetchingNextPage || orders.isFetching}
              onClick={() =>
                void (orders.isFetchNextPageError
                  ? orders.fetchNextPage()
                  : orders.refetch())
              }
            >
              {t("common.retry")}
            </PillButton>
          </div>
        </FormErrorAlert>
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

/** 各类订单开哪种工单（付了还在入账的另算，见 orderTicketKind）；没列出的不显示按钮 */
const TICKET_PHASES: Partial<Record<OrderPhase, OrderTicketKind>> = {
  paid: "invoice",
  failed: "problem",
  expired: "problem",
  refunding: "problem",
  refundFailed: "problem",
};

/**
 * 这笔订单开哪种工单，按钮上的字和预填的内容都只看这里：只有已完成（COMPLETED）的是
 * 「开票 / 售后」；付了还在入账的（PAID / RECHARGING）和失败、过期、退款中、退款失败的是
 * 「问题反馈」；待支付、自己取消的、已退款的不用开（null）。
 */
function orderTicketKind(status: string): OrderTicketKind | null {
  // orderPhase 把付了还在入账的也算成 paid：钱还没加到余额里，多半是来问为什么没到账，不是开票
  if (isCrediting(status)) return "problem";
  return TICKET_PHASES[orderPhase(status)] ?? null;
}

function OrderRow({
  order,
  canRefund,
  onResume,
  onRefund,
  onTicket,
  onCancellingChange,
}: {
  order: PaymentOrder;
  canRefund: boolean;
  onResume: (order: CreatedOrder) => void;
  onRefund: () => void;
  /** 开这一种工单（就是按钮上写的那种） */
  onTicket: ((kind: OrderTicketKind) => void) | null;
  onCancellingChange: (busy: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const [cancelling, setCancelling] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const mountedRef = useRef(true);
  const cancellingRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (cancellingRef.current) {
        cancellingRef.current = false;
        onCancellingChange(false);
      }
    };
  }, [onCancellingChange]);
  const phase = orderPhase(order.status);
  const currentUserId = queryClient.getQueryData<RelayAccountStatus>(
    relayQueryKeys.status,
  )?.user?.id;
  const expiredCrypto =
    phase === "expired" && isCryptoMethod(order.paymentType);
  const stored =
    phase === "pending" || expiredCrypto
      ? recallPayment(order.id, Date.now(), currentUserId)
      : null;
  const ticketKind = orderTicketKind(order.status);

  const cancel = async () => {
    if (cancelling || cancellingRef.current) return;
    cancellingRef.current = true;
    setCancelling(true);
    onCancellingChange(true);
    const target = captureProfileTarget(queryClient);
    try {
      const result = await paymentApi.cancel(order.id);
      if (!isSameSessionTarget(queryClient, target)) return;
      forgetPayment(order.id);
      toast.success(
        result.alreadyPaid
          ? t("luchikey.orders.alreadyPaid")
          : t("luchikey.orders.cancelled"),
      );
      await queryClient.invalidateQueries({
        queryKey: ["luchikey-relay", "payment-orders"],
      });
      if (result.alreadyPaid) {
        // 其实已经付了：余额变了；入账时网关生成一张兑换码当场兑换掉，兑换记录里也多一条
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.dashboard,
        });
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.redeemHistory,
        });
        if (order.orderType === "subscription") {
          void queryClient.invalidateQueries({
            queryKey: relayQueryKeys.subscriptions,
          });
          void queryClient.invalidateQueries({
            queryKey: relayQueryKeys.platformQuotas,
          });
        }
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
        onCancellingChange(false);
      }
      if (mountedRef.current) setCancelling(false);
    }
  };

  const title =
    order.orderType === "subscription"
      ? t("luchikey.orders.subscription")
      : t("luchikey.orders.topUpRow", {
          amount: formatUsd(order.amount, locale),
        });
  return (
    <li className="lk-row flex flex-wrap items-center gap-3 px-3 py-2.5">
      <MethodBadge method={order.paymentType} />
      <div className="flex min-w-0 flex-[1_1_180px] flex-col">
        <span className="truncate text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
          {title}
        </span>
        <span className="lk-num truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {[
            formatPayAmount(order.payAmount, order.currency, locale),
            methodLabel(t, order.paymentType),
            formatDateTime(order.createdAt, locale),
          ].join(" · ")}
        </span>
      </div>
      <StatusPill tone={PHASE_TONE[phase]}>
        {t(`luchikey.orders.phase.${phase}`)}
      </StatusPill>
      <div className="flex items-center gap-1.5">
        {stored && (
          <PillButton size="sm" variant="soft" onClick={() => onResume(stored)}>
            {expiredCrypto
              ? t("luchikey.orders.submitHashResume")
              : t("luchikey.orders.resume")}
          </PillButton>
        )}
        {phase === "pending" && (
          <PillButton
            size="sm"
            variant="muted"
            loading={cancelling}
            onClick={() => setConfirming(true)}
          >
            {t("luchikey.orders.cancel")}
          </PillButton>
        )}
        {canRefund && (
          <PillButton size="sm" variant="muted" icon={Undo2} onClick={onRefund}>
            {t("luchikey.orders.refund")}
          </PillButton>
        )}
        {onTicket && ticketKind && (
          <PillButton
            size="sm"
            variant="ghost"
            icon={LifeBuoy}
            onClick={() => onTicket(ticketKind)}
          >
            {t(
              ticketKind === "invoice"
                ? "luchikey.orders.invoiceTicket"
                : "luchikey.orders.problemTicket",
            )}
          </PillButton>
        )}
      </div>
      <ConfirmDialog
        isOpen={confirming}
        title={t("luchikey.orders.cancelTitle")}
        message={t("luchikey.orders.cancelMessage")}
        confirmText={t("luchikey.orders.cancelConfirm")}
        cancelText={t("luchikey.orders.keepOrder")}
        variant="destructive"
        zIndex="top"
        onConfirm={() => {
          setConfirming(false);
          void cancel();
        }}
        onCancel={() => setConfirming(false)}
      />
    </li>
  );
}

/** 申请退款：写个原因，提交后等管理员处理 */
function RefundDialog({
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
