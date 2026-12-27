import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { invoicesApi, type InvoiceStatus } from "@/lib/api/relayInvoices";
import { fetchShopBridgeOrders } from "@/lib/api/relayShopBridge";
import { retryTransient, useRelaySignedIn } from "../account/queries";

/** 所有发票相关查询均挂在 `luchikey-relay` 前缀下，退出/切换账号时自动整组清空 */
export const invoiceQueryKeys = {
  all: ["luchikey-relay", "invoices"] as const,
  summary: ["luchikey-relay", "invoices", "summary"] as const,
  listAll: ["luchikey-relay", "invoices", "list"] as const,
  list: (status: InvoiceStatus | "", page: number, invoiceNo = "") =>
    ["luchikey-relay", "invoices", "list", status, page, invoiceNo] as const,
  ordersAll: ["luchikey-relay", "invoices", "orders"] as const,
  orders: (
    state: "" | "eligible" | "invoiced",
    page: number,
    pageSize: number,
  ) => ["luchikey-relay", "invoices", "orders", state, page, pageSize] as const,
  gatewayOrderStatus: (ids: readonly number[]) =>
    [
      "luchikey-relay",
      "invoices",
      "order-status",
      [...ids].sort((a, b) => a - b).join(","),
    ] as const,
  shopOrdersAll: ["luchikey-relay", "invoices", "shop-orders"] as const,
  shopOrders: (invoicableOnly: boolean, page: number, pageSize: number) =>
    [
      "luchikey-relay",
      "invoices",
      "shop-orders",
      invoicableOnly,
      page,
      pageSize,
    ] as const,
  detail: (id: number) => ["luchikey-relay", "invoices", "detail", id] as const,
  profiles: ["luchikey-relay", "invoices", "profiles"] as const,
};

export function useInvoiceSummary(enabled = true) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: invoiceQueryKeys.summary,
    queryFn: () => invoicesApi.summary(),
    enabled: enabled && signedIn,
    staleTime: 30_000,
    retry: retryTransient,
  });
}

export function useInvoiceList(
  status: InvoiceStatus | "",
  page: number,
  enabled = true,
  invoiceNo = "",
) {
  const signedIn = useRelaySignedIn();
  const trimmedNo = invoiceNo.trim();
  return useQuery({
    queryKey: invoiceQueryKeys.list(status, page, trimmedNo),
    queryFn: () =>
      invoicesApi.list({
        status,
        ...(trimmedNo ? { invoiceNo: trimmedNo } : {}),
        page,
        pageSize: 20,
      }),
    enabled: enabled && signedIn,
    staleTime: 15_000,
    retry: retryTransient,
    placeholderData: keepPreviousData,
  });
}

export function useInvoiceOrders(
  state: "" | "eligible" | "invoiced",
  page: number,
  pageSize = 20,
  enabled = true,
) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: invoiceQueryKeys.orders(state, page, pageSize),
    queryFn: () => invoicesApi.orders({ state, page, pageSize }),
    enabled: enabled && signedIn,
    staleTime: 15_000,
    retry: retryTransient,
    placeholderData: keepPreviousData,
  });
}

export function useShopBridgeOrders(
  invoicableOnly: boolean,
  page: number,
  pageSize = 20,
  enabled = true,
) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: invoiceQueryKeys.shopOrders(invoicableOnly, page, pageSize),
    queryFn: () => fetchShopBridgeOrders({ page, pageSize, invoicableOnly }),
    enabled: enabled && signedIn,
    staleTime: 15_000,
    retry: false,
    placeholderData: keepPreviousData,
  });
}

export function useInvoiceProfiles(enabled = true) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: invoiceQueryKeys.profiles,
    queryFn: () => invoicesApi.listProfiles(),
    enabled: enabled && signedIn,
    staleTime: 60_000,
    retry: retryTransient,
  });
}

export function useInvoiceDetail(id: number | null, enabled = true) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: invoiceQueryKeys.detail(id ?? 0),
    queryFn: () => invoicesApi.get(id ?? 0),
    enabled: enabled && signedIn && id !== null && id > 0,
    staleTime: 5_000,
    retry: retryTransient,
  });
}

const INVOICE_ORDER_STATUS_CHUNK_SIZE = 100;

/** 供「我的订单」批量查询 COMPLETED 站内订单的开票状态（>100 笔按 ≤100 分块并发查询合并，失败分块显式记录供 fail-closed 判定） */
export function useGatewayOrderInvoiceStatus(
  ids: readonly number[],
  enabled = true,
) {
  const signedIn = useRelaySignedIn();
  const normalizedIds = [
    ...new Set(ids.filter((id) => Number.isFinite(id) && id > 0)),
  ].sort((a, b) => a - b);
  return useQuery({
    queryKey: invoiceQueryKeys.gatewayOrderStatus(normalizedIds),
    queryFn: async () => {
      const chunks: number[][] = [];
      for (
        let i = 0;
        i < normalizedIds.length;
        i += INVOICE_ORDER_STATUS_CHUNK_SIZE
      ) {
        chunks.push(
          normalizedIds.slice(i, i + INVOICE_ORDER_STATUS_CHUNK_SIZE),
        );
      }
      const results = await Promise.allSettled(
        chunks.map((chunk) =>
          invoicesApi.orders({ ids: chunk, page: 1, pageSize: chunk.length }),
        ),
      );
      const itemMap = new Map<
        number,
        Awaited<ReturnType<typeof invoicesApi.orders>>["items"][number]
      >();
      const coveredIds: number[] = [];
      const failedIds: number[] = [];
      let firstError: unknown = null;
      let fulfilledCount = 0;
      results.forEach((result, index) => {
        const chunk = chunks[index];
        if (result.status === "fulfilled") {
          fulfilledCount += 1;
          for (const id of chunk) coveredIds.push(id);
          for (const item of result.value.items) {
            itemMap.set(item.id, item);
          }
        } else {
          if (firstError === null) firstError = result.reason;
          for (const id of chunk) failedIds.push(id);
        }
      });
      if (fulfilledCount === 0 && firstError !== null) {
        throw firstError;
      }
      const items = [...itemMap.values()];
      return {
        items,
        total: items.length,
        coveredIds,
        failedIds,
      };
    },
    enabled: enabled && signedIn && normalizedIds.length > 0,
    staleTime: 20_000,
    retry: false,
  });
}
