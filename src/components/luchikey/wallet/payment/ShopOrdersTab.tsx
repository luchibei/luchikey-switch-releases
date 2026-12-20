import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Check,
  Copy,
  FileText,
  Gift,
  RefreshCw,
  Store,
} from "lucide-react";
import {
  FormErrorAlert,
  PillButton,
  StatusPill,
  useCopyFeedback,
  type StatusTone,
} from "@/components/luchikey/kit";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  fetchShopBridgeOrders,
  type ShopBridgeOrder,
} from "@/lib/api/relayShopBridge";
import { settingsApi } from "@/lib/api/settings";
import { formatDateTime } from "@/lib/luchikey/format";
import { formatPayAmount } from "@/lib/luchikey/payment";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useOptionalRelayAccount } from "../../account/RelayAccountProvider";
import { useRelaySignedIn } from "../../account/queries";
import {
  invoiceBlockedReasonText,
  invoiceStatusLabel,
  invoiceStatusTone,
} from "../../invoices/invoiceFormat";
import { openInvoicesPage } from "../../invoices/invoiceIntent";
import { openShop } from "../openShop";
import { extractRedeemCode } from "../redeemCode";
import { requestRedeemWithCode } from "../redeemIntent";

const PAGE_SIZE = 20;

interface FulfillmentEntry {
  raw: string;
  redeemCode: string | null;
}

function shopOrderTone(status: string): StatusTone {
  const code = status.trim().toLowerCase();
  if (code === "completed" || code === "paid" || code === "delivered") {
    return "ok";
  }
  if (code === "pending" || code === "paying") return "info";
  if (code.includes("refund")) return "warn";
  return "off";
}

function shopOrderStatusLabel(t: TFunction, status: string): string {
  const code = status.trim().toLowerCase();
  switch (code) {
    case "completed":
    case "paid":
      return t("luchikey.shopOrders.statusPaid", { defaultValue: "已完成" });
    case "delivered":
      return t("luchikey.shopOrders.statusDelivered", {
        defaultValue: "已发货",
      });
    case "pending":
    case "paying":
      return t("luchikey.shopOrders.statusPending", { defaultValue: "待支付" });
    case "partially_refunded":
      return t("luchikey.shopOrders.statusPartiallyRefunded", {
        defaultValue: "部分退款",
      });
    case "refunded":
      return t("luchikey.shopOrders.statusRefunded", {
        defaultValue: "已退款",
      });
    case "cancelled":
    case "canceled":
    case "expired":
      return t("luchikey.shopOrders.statusCancelled", {
        defaultValue: "已取消",
      });
    default:
      return status;
  }
}

function isBalanceRedeemableOrder(order: ShopBridgeOrder): boolean {
  const kind = (order.redemptionKind ?? "").trim().toLowerCase();
  return !kind || kind === "recharge_card";
}

function parseSafeHttpsUrl(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (!parsed.hostname || parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractFulfillmentEntries(order: ShopBridgeOrder): FulfillmentEntry[] {
  const balanceRedeemable = isBalanceRedeemableOrder(order);
  const lines = (order.fulfillmentPayload ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length > 0) {
    return lines.map((line) => ({
      raw: line,
      redeemCode: balanceRedeemable ? extractRedeemCode(line) : null,
    }));
  }
  if (balanceRedeemable && order.redemptionUrl) {
    const extracted = extractRedeemCode(order.redemptionUrl);
    if (extracted) {
      return [{ raw: extracted, redeemCode: extracted }];
    }
  }
  return [];
}

function isShopBridgeUnavailableError(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.status === 503 || error.reason === "SHOP_BRIDGE_UNAVAILABLE")
  );
}

export function ShopOrdersTab({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const signedIn = useRelaySignedIn();
  const relayAccount = useOptionalRelayAccount();
  const relayOrigin =
    relayAccount?.status?.effectiveOrigin ?? relayAccount?.status?.host;

  const query = useInfiniteQuery({
    queryKey: ["luchikey-relay", "shop-bridge", "orders"],
    queryFn: ({ pageParam }) =>
      fetchShopBridgeOrders({ page: pageParam, pageSize: PAGE_SIZE }),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page < last.pages ? last.page + 1 : undefined,
    enabled: signedIn,
    staleTime: 20_000,
    retry: false,
  });

  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: ShopBridgeOrder[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.orderNo)) continue;
        seen.add(item.orderNo);
        out.push(item);
      }
    }
    return out;
  }, [query.data?.pages]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-end">
        <PillButton
          size="sm"
          variant="muted"
          icon={RefreshCw}
          loading={query.isFetching && !query.isFetchingNextPage}
          onClick={() => void query.refetch()}
        >
          {t("luchikey.home.refresh")}
        </PillButton>
      </div>

      {query.isError && items.length === 0 ? (
        isShopBridgeUnavailableError(query.error) ? (
          <div
            data-testid="lk-shop-orders-unavailable"
            className="lk-panel flex flex-col items-start gap-3 px-4 py-4"
          >
            <div className="flex items-start gap-2.5">
              <Store
                className="mt-0.5 h-4 w-4 shrink-0 text-[var(--lk-ink-3)]"
                aria-hidden="true"
              />
              <p className="m-0 text-[13px] leading-5 text-[var(--lk-ink-2)]">
                {t("luchikey.shopOrders.unavailable", {
                  defaultValue: "官方代充商店服务暂时不可用，请稍后重试。",
                })}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <PillButton
                size="sm"
                variant="outline"
                loading={query.isFetching}
                onClick={() => void query.refetch()}
              >
                {t("common.retry")}
              </PillButton>
              <PillButton
                size="sm"
                variant="soft"
                icon={ArrowUpRight}
                onClick={() => openShop(t, locale, relayOrigin)}
              >
                {t("luchikey.shopOrders.goToShop", {
                  defaultValue: "前往官方商店",
                })}
              </PillButton>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <FormErrorAlert>
              {t("luchikey.shopOrders.loadFailed", {
                error: relayErrorMessage(t, query.error),
                defaultValue: `商店订单加载失败：${relayErrorMessage(t, query.error)}`,
              })}
            </FormErrorAlert>
            <PillButton
              size="sm"
              variant="outline"
              className="self-start"
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {t("common.retry")}
            </PillButton>
          </div>
        )
      ) : query.isLoading ? (
        <div aria-hidden="true" className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-[72px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="m-0 py-8 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.shopOrders.empty", { defaultValue: "暂无商店订单" })}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((order) => (
            <ShopOrderRow
              key={order.orderNo}
              order={order}
              locale={locale}
              onClose={onClose}
            />
          ))}
        </ul>
      )}

      {query.hasNextPage && (
        <PillButton
          variant="link"
          className="self-center"
          loading={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t("luchikey.shopOrders.more", { defaultValue: "加载更多商店订单" })}
        </PillButton>
      )}
    </div>
  );
}

function FulfillmentEntryRow({
  entry,
  onClose,
}: {
  entry: FulfillmentEntry;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const codeCopy = useCopyFeedback();

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--lk-fill)] px-3 py-2">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-[11px] font-medium text-[var(--lk-ink-3)]">
          {t("luchikey.shopOrders.cardCodeLabel", {
            defaultValue: "发卡卡密",
          })}
        </span>
        <code className="lk-num truncate text-[12.5px] font-bold text-[var(--lk-ink-1)]">
          {entry.raw}
        </code>
      </div>
      <div className="flex items-center gap-1.5">
        <PillButton
          size="sm"
          variant="ghost"
          icon={codeCopy.copied ? Check : Copy}
          onClick={() =>
            void codeCopy.copy(entry.raw, {
              successMessage: t("luchikey.shopOrders.copiedCode", {
                defaultValue: "已复制卡密",
              }),
              errorMessage: t("luchikey.invoices.detail.copyFailed", {
                defaultValue: "复制失败",
              }),
            })
          }
        >
          {t("luchikey.shopOrders.copyCode", { defaultValue: "复制卡密" })}
        </PillButton>
        {entry.redeemCode && (
          <PillButton
            size="sm"
            variant="soft"
            icon={Gift}
            onClick={() => {
              onClose();
              requestRedeemWithCode(entry.redeemCode!);
            }}
          >
            {t("luchikey.shopOrders.redeemNow", {
              defaultValue: "一键兑换",
            })}
          </PillButton>
        )}
      </div>
    </div>
  );
}

function ShopOrderRow({
  order,
  locale,
  onClose,
}: {
  order: ShopBridgeOrder;
  locale: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const orderCopy = useCopyFeedback();
  const fulfillmentEntries = extractFulfillmentEntries(order);
  const safeRedemptionUrl = !isBalanceRedeemableOrder(order)
    ? parseSafeHttpsUrl(order.redemptionUrl)
    : null;

  const firstProduct = order.products[0];
  const title = firstProduct
    ? `${firstProduct.title}${
        order.products.length > 1
          ? ` ${t("luchikey.shopOrders.moreProducts", {
              count: order.products.length - 1,
              defaultValue: `+${order.products.length - 1} 件商品`,
            })}`
          : ""
      }`
    : order.orderNo;

  const blockedHint =
    !order.invoiceEligible && !order.invoiceNo && order.invoiceBlockedReason
      ? invoiceBlockedReasonText(t, order.invoiceBlockedReason)
      : "";

  return (
    <li className="lk-row flex flex-col gap-2 px-3.5 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[13.5px] font-bold text-[var(--lk-ink-1)]">
            {title}
          </span>
          <div className="lk-num flex flex-wrap items-center gap-x-2 text-[12px] text-[var(--lk-ink-3)]">
            <span className="font-semibold text-[var(--lk-ink-1)]">
              {formatPayAmount(order.totalAmount, order.currency, locale)}
            </span>
            <span>·</span>
            <button
              type="button"
              onClick={() =>
                void orderCopy.copy(order.orderNo, {
                  successMessage: t("luchikey.coupons.orders.copied"),
                  errorMessage: t("luchikey.coupons.orders.copyFailed", {
                    no: order.orderNo,
                  }),
                })
              }
              className="inline-flex items-center gap-1 hover:text-[var(--lk-ink-1)]"
            >
              <span>{order.orderNo}</span>
              {orderCopy.copied ? (
                <Check className="h-3 w-3" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
            </button>
            <span>·</span>
            <span>
              {formatDateTime(order.paidAt ?? order.createdAt, locale)}
            </span>
          </div>
        </div>
        <StatusPill tone={shopOrderTone(order.status)} size="sm">
          {shopOrderStatusLabel(t, order.status)}
        </StatusPill>
      </div>

      {fulfillmentEntries.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {fulfillmentEntries.map((entry, idx) => (
            <FulfillmentEntryRow
              key={`${order.orderNo}-code-${idx}`}
              entry={entry}
              onClose={onClose}
            />
          ))}
        </div>
      )}

      {safeRedemptionUrl && (
        <div className="flex justify-end">
          <PillButton
            size="sm"
            variant="soft"
            icon={ArrowUpRight}
            onClick={() =>
              void settingsApi.openExternal(safeRedemptionUrl).catch(() => {})
            }
          >
            {t("luchikey.shopOrders.openRedemption", {
              defaultValue: "前往激活",
            })}
          </PillButton>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        {blockedHint ? (
          <span className="text-[11.5px] text-[var(--lk-ink-3)]">
            {blockedHint}
          </span>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-1.5">
          {order.invoiceEligible ? (
            <PillButton
              size="sm"
              variant="outline"
              icon={FileText}
              onClick={() => {
                onClose();
                openInvoicesPage({ source: "shop", orderNo: order.orderNo });
              }}
            >
              {t("luchikey.shopOrders.applyInvoice", {
                defaultValue: "申请开票",
              })}
            </PillButton>
          ) : order.invoiceNo || order.invoiceStatus ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                openInvoicesPage({ source: "shop" });
              }}
              className="rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
            >
              <StatusPill
                tone={
                  order.invoiceStatus
                    ? invoiceStatusTone(order.invoiceStatus)
                    : "info"
                }
                size="sm"
              >
                {t("luchikey.shopOrders.invoicePill", {
                  status: order.invoiceStatus
                    ? invoiceStatusLabel(t, order.invoiceStatus)
                    : order.invoiceNo ?? "",
                  defaultValue: `发票 · ${
                    order.invoiceStatus
                      ? invoiceStatusLabel(t, order.invoiceStatus)
                      : order.invoiceNo ?? ""
                  }`,
                })}
              </StatusPill>
            </button>
          ) : null}
        </div>
      </div>
    </li>
  );
}
