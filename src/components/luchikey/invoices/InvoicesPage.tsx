import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  Bookmark,
  Download,
  Info,
  LogIn,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  TriangleAlert,
  X,
} from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  ChipGroup,
  FormErrorAlert,
  PillButton,
  RoundBadge,
  SegmentedSwitch,
  SheetHeader,
  StatusPill,
} from "@/components/luchikey/kit";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  INVOICE_STATUSES,
  invoicesApi,
  type Invoice,
  type InvoiceFileKind,
  type InvoiceOrder,
  type InvoiceSourceType,
  type InvoiceStatus,
} from "@/lib/api/relayInvoices";
import {
  fetchShopBridgeOrders,
  type ShopBridgeOrder,
} from "@/lib/api/relayShopBridge";
import { formatDateTime } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import type { GlobalPage } from "@/lib/navigation";
import { toast } from "@/lib/toast";
import { subscribeWindowFocus } from "@/lib/windowActivity";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import { useSupportCenter } from "../support/SupportCenter";
import { methodLabel } from "../wallet/payment/paymentText";
import {
  InvoiceApplyDialog,
  fromGatewayOrder,
  fromShopOrder,
  type SelectedApplyOrder,
} from "./InvoiceApplyDialog";
import {
  InvoiceDetailDialog,
  runInvoiceFileDownload,
} from "./InvoiceDetailDialog";
import { InvoiceEditDialog } from "./InvoiceEditDialog";
import { InvoiceFeePayDialog } from "./InvoiceFeePayDialog";
import { InvoiceProfilesDialog } from "./InvoiceProfilesDialog";
import {
  FeeRefundStatusPill,
  InvoiceSourceBadge,
  InvoiceStatusPill,
} from "./InvoiceStatusPill";
import {
  formatCny,
  invoiceBlockedReasonText,
  invoiceStatusLabel,
  isBeforeCutoffBlockedReason,
} from "./invoiceFormat";
import {
  subscribeInvoiceIntent,
  takeInvoiceIntent,
  type InvoiceDeepLink,
} from "./invoiceIntent";
import {
  invoiceQueryKeys,
  useInvoiceList,
  useInvoiceOrders,
  useInvoiceSummary,
  useShopBridgeOrders,
} from "./invoiceQueries";

export function InvoicesPage({
  onNavigate: _onNavigate,
}: {
  onNavigate?: (page: GlobalPage) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const { signedIn, loading, status, openLogin, reportError } =
    useRelayAccount();
  const ownerId = signedIn ? (status?.user?.id ?? null) : null;
  const prevOwnerIdRef = useRef<number | null>(ownerId);
  const support = useSupportCenter();

  const summaryQuery = useInvoiceSummary(signedIn);
  const summary = summaryQuery.data;
  const maxOrders = summary?.maxOrders ?? 100;
  const gatewaySpecialRate =
    summary?.config.taxOptions.find((opt) => opt.feeRate > 0)?.feeRate ?? 5;

  // 订单来源切换：切换时严格清空已选订单，避免跨来源混选（INVOICE_CROSS_SOURCE_MIXED）
  const [source, setSource] = useState<InvoiceSourceType>("gateway");
  const [gatewaySelection, setGatewaySelection] = useState<
    Map<number, InvoiceOrder>
  >(() => new Map());
  const [shopSelection, setShopSelection] = useState<
    Map<string, ShopBridgeOrder>
  >(() => new Map());

  const [statusFilter, setStatusFilter] = useState<InvoiceStatus | "">("");
  const [invoiceNoQuery, setInvoiceNoQuery] = useState("");
  const [debouncedInvoiceNo, setDebouncedInvoiceNo] = useState("");
  const [invoicePage, setInvoicePage] = useState(1);

  useEffect(() => {
    const trimmed = invoiceNoQuery.trim();
    if (!trimmed) {
      setDebouncedInvoiceNo((prev) => {
        if (prev !== "") setInvoicePage(1);
        return "";
      });
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedInvoiceNo(trimmed);
      setInvoicePage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [invoiceNoQuery]);

  const [gatewayState, setGatewayState] = useState<
    "" | "eligible" | "invoiced"
  >("");
  const [gatewayPage, setGatewayPage] = useState(1);
  const [shopOnlyInvoicable, setShopOnlyInvoicable] = useState(false);
  const [shopPage, setShopPage] = useState(1);

  const [deepLinkNotice, setDeepLinkNotice] = useState<string | null>(null);

  // 对话框状态
  const [profilesOpen, setProfilesOpen] = useState(false);
  const [applyOpen, setApplyOpen] = useState(false);
  const [applyOrders, setApplyOrders] = useState<SelectedApplyOrder[]>([]);
  const [feePayInvoice, setFeePayInvoice] = useState<Invoice | null>(null);
  const [detailTarget, setDetailTarget] = useState<Invoice | null>(null);
  const [editTarget, setEditTarget] = useState<Invoice | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Invoice | null>(null);
  const [cancellingId, setCancellingId] = useState<number | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const deepLinkReqIdRef = useRef(0);
  const cancellingRef = useRef(false);
  const lastFocusRefreshRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset selections, open dialogs, and pending deep links on sign-out or account switch
  useEffect(() => {
    const switched = prevOwnerIdRef.current !== ownerId;
    prevOwnerIdRef.current = ownerId;
    if (signedIn && !switched) return;
    deepLinkReqIdRef.current += 1;
    lastFocusRefreshRef.current = 0;
    setGatewaySelection(new Map());
    setShopSelection(new Map());
    setProfilesOpen(false);
    setApplyOpen(false);
    setApplyOrders([]);
    setFeePayInvoice(null);
    setDetailTarget(null);
    setEditTarget(null);
    setCancelTarget(null);
    setDeepLinkNotice(null);
    setInvoicePage(1);
    setGatewayPage(1);
    setShopPage(1);
  }, [signedIn, ownerId]);

  const listQuery = useInvoiceList(
    statusFilter,
    invoicePage,
    signedIn,
    debouncedInvoiceNo,
  );
  // 保留最近一条发票（无筛选时读取），在用户未设默认抬头时自动沿用抬头
  const latestInvoice =
    !statusFilter && !debouncedInvoiceNo && invoicePage === 1
      ? (listQuery.data?.items?.[0] ?? null)
      : null;
  const gatewayOrdersQuery = useInvoiceOrders(
    gatewayState,
    gatewayPage,
    20,
    signedIn && source === "gateway",
  );
  const shopOrdersQuery = useShopBridgeOrders(
    shopOnlyInvoicable,
    shopPage,
    20,
    signedIn && source === "shop",
  );

  // 取消/开票导致末页清空时自动钳制页码，避免困在无翻页按钮的空第 2 页
  useEffect(() => {
    if (!listQuery.data || listQuery.isPlaceholderData) return;
    const totalPages = Math.max(1, listQuery.data.pages);
    if (invoicePage > totalPages) setInvoicePage(totalPages);
  }, [listQuery.data, listQuery.isPlaceholderData, invoicePage]);

  useEffect(() => {
    if (!gatewayOrdersQuery.data || gatewayOrdersQuery.isPlaceholderData)
      return;
    const totalPages = Math.max(1, gatewayOrdersQuery.data.pages);
    if (gatewayPage > totalPages) setGatewayPage(totalPages);
  }, [
    gatewayOrdersQuery.data,
    gatewayOrdersQuery.isPlaceholderData,
    gatewayPage,
  ]);

  useEffect(() => {
    if (!shopOrdersQuery.data || shopOrdersQuery.isPlaceholderData) return;
    const totalPages = Math.max(1, shopOrdersQuery.data.pages);
    if (shopPage > totalPages) setShopPage(totalPages);
  }, [shopOrdersQuery.data, shopOrdersQuery.isPlaceholderData, shopPage]);

  const handleSourceChange = useCallback((next: InvoiceSourceType) => {
    setSource(next);
    setGatewaySelection(new Map());
    setShopSelection(new Map());
    setDeepLinkNotice(null);
  }, []);

  const refreshAll = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: invoiceQueryKeys.all });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.dashboard });
  }, [queryClient]);

  // 窗口从外部浏览器回焦（含未最小化状态）时节流刷新开票列表与订单状态
  useEffect(() => {
    if (!signedIn) return;
    return subscribeWindowFocus(() => {
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < 15_000) return;
      lastFocusRefreshRef.current = now;
      void queryClient.invalidateQueries({ queryKey: invoiceQueryKeys.all });
    });
  }, [signedIn, queryClient]);

  const openPreCutoffTicket = useCallback(
    (orderLabel: string, amountText: string, paidAtText?: string | null) => {
      const lines = [
        `${t("luchikey.tickets.prefill.orderNo", { defaultValue: "订单号" })}: ${orderLabel}`,
        `${t("luchikey.tickets.prefill.paid", { defaultValue: "实付金额" })}: ${amountText}`,
        ...(paidAtText
          ? [
              `${t("luchikey.tickets.prefill.time", { defaultValue: "时间" })}: ${paidAtText}`,
            ]
          : []),
        "",
        t("luchikey.invoices.orders.preCutoffTicketBody", {
          defaultValue:
            "该订单支付时间早于自助开票起始日期，请协助人工核实并开具发票。",
        }),
      ];
      support.openTickets({
        title: t("luchikey.invoices.orders.preCutoffTicketTitle", {
          order: orderLabel,
          defaultValue: `历史订单开票咨询：${orderLabel}`,
        }),
        body: lines.join("\n"),
        category: t("luchikey.tickets.prefill.billingCategory", {
          defaultValue: "账户与充值",
        }),
      });
    },
    [support, t],
  );

  // 消费来自「我的订单 / 商店订单」的深链意图
  const consumeDeepLink = useCallback(
    async (intent: InvoiceDeepLink) => {
      if (!signedIn || !summary) return;
      const reqId = ++deepLinkReqIdRef.current;
      const stale = () =>
        !mountedRef.current || deepLinkReqIdRef.current !== reqId;
      setDeepLinkNotice(null);

      // 优先处理直接查看关联发票（如开票服务费订单点击「查看发票」）
      if (intent.invoiceId || intent.invoiceNo) {
        try {
          if (intent.invoiceId) {
            const inv = await invoicesApi.get(intent.invoiceId);
            if (stale()) return;
            setDetailTarget(inv);
            return;
          }
          if (intent.invoiceNo) {
            const res = await invoicesApi.list({
              invoiceNo: intent.invoiceNo,
              page: 1,
              pageSize: 1,
            });
            if (stale()) return;
            const found = res.items[0];
            if (found) {
              setDetailTarget(found);
              return;
            }
          }
        } catch (error) {
          if (stale()) return;
          setDeepLinkNotice(relayErrorMessage(t, error));
          reportError(error);
          return;
        }
        if (stale()) return;
        setDeepLinkNotice(
          t("luchikey.invoices.errors.INVOICE_NOT_FOUND", {
            defaultValue: "未找到该发票记录",
          }),
        );
        return;
      }

      const targetSource: InvoiceSourceType = intent.source ?? "gateway";
      setSource(targetSource);
      setGatewaySelection(new Map());
      setShopSelection(new Map());

      const orderLabel =
        intent.orderNo ?? (intent.orderId ? `#${intent.orderId}` : "");
      if (!orderLabel) return;

      if (!summary.enabled) {
        setDeepLinkNotice(
          t("luchikey.invoices.orders.deepLinkDisabled", {
            order: orderLabel,
            defaultValue: `当前暂不开放新的开票申请，无法为订单 ${orderLabel} 发起开票。`,
          }),
        );
        return;
      }

      try {
        if (targetSource === "gateway" && intent.orderId) {
          const res = await invoicesApi.orders({
            ids: [intent.orderId],
            page: 1,
            pageSize: 1,
          });
          if (stale()) return;
          const found = res.items.find((o) => o.id === intent.orderId);
          if (found?.eligible) {
            setGatewaySelection(new Map([[found.id, found]]));
            setApplyOrders([fromGatewayOrder(found)]);
            setApplyOpen(true);
            return;
          }
        } else if (targetSource === "shop" && intent.orderNo) {
          const MAX_SCAN_PAGES = 5;
          for (let p = 1; p <= MAX_SCAN_PAGES; p += 1) {
            const res = await fetchShopBridgeOrders({
              page: p,
              pageSize: 100,
              invoicableOnly: true,
            });
            if (stale()) return;
            const found = res.items.find((o) => o.orderNo === intent.orderNo);
            if (found?.invoiceEligible) {
              setShopSelection(new Map([[found.orderNo, found]]));
              setApplyOrders([fromShopOrder(found)]);
              setApplyOpen(true);
              return;
            }
            if (p >= res.pages || res.items.length === 0) break;
          }
        }
        if (stale()) return;
        setDeepLinkNotice(
          t("luchikey.invoices.orders.deepLinkIneligible", {
            order: orderLabel,
            defaultValue: `跳转的订单 ${orderLabel} 暂不满足开票条件或已关联发票。`,
          }),
        );
      } catch (error) {
        if (stale()) return;
        setDeepLinkNotice(relayErrorMessage(t, error));
        reportError(error);
      }
    },
    [signedIn, summary, t, reportError],
  );

  useEffect(() => {
    if (!signedIn || !summary) return;
    const run = () => {
      const intent = takeInvoiceIntent();
      if (intent) void consumeDeepLink(intent);
    };
    run();
    return subscribeInvoiceIntent(run);
  }, [signedIn, summary, consumeDeepLink]);

  const selectedCount =
    source === "gateway" ? gatewaySelection.size : shopSelection.size;
  const selectedTotal = useMemo(() => {
    const cents =
      source === "gateway"
        ? Array.from(gatewaySelection.values()).reduce(
            (sum, o) => sum + Math.round(o.payAmount * 100),
            0,
          )
        : Array.from(shopSelection.values()).reduce(
            (sum, o) => sum + Math.round(o.totalAmount * 100),
            0,
          );
    return cents / 100;
  }, [source, gatewaySelection, shopSelection]);

  const openApplyWithCurrentSelection = () => {
    const picked =
      source === "gateway"
        ? Array.from(gatewaySelection.values()).map(fromGatewayOrder)
        : Array.from(shopSelection.values()).map(fromShopOrder);
    setApplyOrders(picked);
    setApplyOpen(true);
  };

  const handleConfirmCancel = async (invoice: Invoice) => {
    if (cancellingRef.current || cancellingId !== null) return;
    const sessionTarget = captureProfileTarget(queryClient);
    cancellingRef.current = true;
    setCancellingId(invoice.id);
    try {
      await invoicesApi.cancel(invoice.id);
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      toast.success(
        t("luchikey.invoices.list.cancelledToast", {
          defaultValue: "开票申请已取消",
        }),
      );
      if (mountedRef.current) {
        setCancelTarget(null);
        if (detailTarget?.id === invoice.id) {
          setDetailTarget(null);
        }
      }
      refreshAll();
    } catch (error) {
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      if (mountedRef.current) setCancelTarget(null);
      toast.error(relayErrorMessage(t, error));
      reportError(error);
    } finally {
      cancellingRef.current = false;
      if (mountedRef.current) setCancellingId(null);
    }
  };

  const handleDownloadFile = async (
    invoice: Invoice,
    kind: InvoiceFileKind,
  ) => {
    const key = `${invoice.id}:${kind}`;
    if (downloadingKey !== null) return;
    setDownloadingKey(key);
    try {
      await runInvoiceFileDownload(t, invoice.id, kind, reportError);
    } finally {
      setDownloadingKey(null);
    }
  };

  const refreshing =
    summaryQuery.isFetching ||
    listQuery.isFetching ||
    (source === "gateway"
      ? gatewayOrdersQuery.isFetching
      : shopOrdersQuery.isFetching);

  return (
    <>
      <SheetHeader
        className="px-[30px] pt-6"
        icon={ReceiptText}
        tone="blue"
        title={t("luchikey.invoices.title", { defaultValue: "自助开票" })}
        subtitle={t("luchikey.invoices.subtitle", {
          defaultValue:
            "合并开具中转站充值或官方代充发票，支持管理常用抬头与本地下载",
        })}
        actions={
          signedIn ? (
            <div className="flex flex-wrap items-center gap-2">
              <PillButton
                variant="outline"
                icon={Bookmark}
                onClick={() => setProfilesOpen(true)}
              >
                {t("luchikey.invoices.manageProfiles", {
                  defaultValue: "常用抬头",
                })}
              </PillButton>
              <PillButton
                variant="muted"
                icon={RefreshCw}
                loading={refreshing}
                onClick={refreshAll}
              >
                {t("luchikey.invoices.refresh", { defaultValue: "刷新" })}
              </PillButton>
              {summary?.enabled && (
                <PillButton icon={Plus} onClick={openApplyWithCurrentSelection}>
                  {t("luchikey.invoices.applyNew", {
                    defaultValue: "申请开票",
                  })}
                </PillButton>
              )}
            </div>
          ) : undefined
        }
      />

      <div
        id="main-content"
        className="lk-page-scroll relative min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-6 pb-20 pe-[22px] ps-[30px] pt-[22px]">
          {!signedIn && !loading && (
            <div className="lk-panel flex flex-col items-center gap-3 px-6 py-10 text-center">
              <RoundBadge icon={ReceiptText} tone="blue" size={44} />
              <p className="m-0 max-w-[380px] text-[13.5px] leading-5 text-[var(--lk-ink-2)]">
                {t("luchikey.invoices.signedOutHint", {
                  defaultValue:
                    "登录后可申请开具电子发票、查看开票记录与下载历史发票。",
                })}
              </p>
              <PillButton icon={LogIn} onClick={openLogin}>
                {t("luchikey.hub.f.signIn.label", { defaultValue: "登录" })}
              </PillButton>
            </div>
          )}

          {signedIn && summaryQuery.isError && !summary && (
            <div className="flex flex-col gap-2">
              <FormErrorAlert>
                {relayErrorMessage(t, summaryQuery.error)}
              </FormErrorAlert>
              <PillButton
                size="sm"
                variant="outline"
                className="self-start"
                loading={summaryQuery.isFetching}
                onClick={() => void summaryQuery.refetch()}
              >
                {t("common.retry")}
              </PillButton>
            </div>
          )}

          {signedIn && summary && !summary.enabled && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-[16px] bg-[var(--lk-status-warn-bg)] px-4 py-3 text-[13px] leading-5 text-[var(--lk-status-warn-fg)]"
            >
              <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {t("luchikey.invoices.closedNotice", {
                  defaultValue:
                    "当前暂不开放新的开票申请，历史发票仍可查看、下载、编辑或取消。",
                })}
              </span>
            </div>
          )}

          {signedIn && deepLinkNotice && (
            <div
              role="status"
              className="flex items-start justify-between gap-2.5 rounded-[16px] bg-[var(--lk-status-warn-bg)] px-4 py-3 text-[13px] leading-5 text-[var(--lk-status-warn-fg)]"
            >
              <div className="flex items-start gap-2">
                <TriangleAlert
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
                <span>{deepLinkNotice}</span>
              </div>
              <PillButton
                size="sm"
                variant="ghost"
                onClick={() => setDeepLinkNotice(null)}
              >
                {t("common.close")}
              </PillButton>
            </div>
          )}

          {signedIn && (
            <>
              {/* 订单来源分段切换器（短文案防窄窗截断，右侧显示当前来源完整费率说明） */}
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
                <SegmentedSwitch
                  className="max-w-full"
                  ariaLabel={t("luchikey.invoices.sourceLabel", {
                    defaultValue: "订单来源",
                  })}
                  value={source}
                  onChange={handleSourceChange}
                  options={[
                    {
                      value: "gateway",
                      label: t("luchikey.invoices.sources.gatewayShort", {
                        defaultValue: "中转站",
                      }),
                    },
                    {
                      value: "shop",
                      label: t("luchikey.invoices.sources.shopShort", {
                        defaultValue: "官方代充",
                      }),
                    },
                  ]}
                />
                <span className="lk-num text-[12.5px] font-medium text-[var(--lk-ink-3)]">
                  {source === "shop"
                    ? t("luchikey.invoices.sources.shop", {
                        defaultValue: "官方代充（普票 7% / 专票 10%）",
                      })
                    : t("luchikey.invoices.sources.gateway", {
                        rate: gatewaySpecialRate,
                        defaultValue: `中转站充值（普票免费 / 专票 ${gatewaySpecialRate}%）`,
                      })}
                </span>
              </div>

              {/* 卡片 1：我的开票记录 */}
              <InvoiceListCard
                locale={locale}
                statusFilter={statusFilter}
                onStatusFilterChange={(next) => {
                  setStatusFilter(next);
                  setInvoicePage(1);
                }}
                invoiceNoQuery={invoiceNoQuery}
                debouncedInvoiceNo={debouncedInvoiceNo}
                onInvoiceNoQueryChange={(next) => {
                  setInvoiceNoQuery(next);
                  if (!next.trim()) setInvoicePage(1);
                }}
                page={invoicePage}
                onPageChange={setInvoicePage}
                query={listQuery}
                cancellingId={cancellingId}
                downloadingKey={downloadingKey}
                onPayFee={(inv) => setFeePayInvoice(inv)}
                onDetail={(inv) => setDetailTarget(inv)}
                onEdit={(inv) => setEditTarget(inv)}
                onCancel={(inv) => setCancelTarget(inv)}
                onDownload={(inv, kind) => void handleDownloadFile(inv, kind)}
              />

              {/* 卡片 2：可开票与历史订单选择器 */}
              <InvoiceOrderPickerCard
                locale={locale}
                source={source}
                startAt={
                  source === "shop"
                    ? (summary?.config.shopStartAt ?? "")
                    : (summary?.config.startAt ?? "")
                }
                endAt={
                  source === "shop" ? (summary?.config.shopEndAt ?? "") : ""
                }
                enabled={Boolean(summary?.enabled)}
                maxOrders={maxOrders}
                gatewayState={gatewayState}
                onGatewayStateChange={(next) => {
                  setGatewayState(next);
                  setGatewayPage(1);
                }}
                gatewayPage={gatewayPage}
                onGatewayPageChange={setGatewayPage}
                gatewayQuery={gatewayOrdersQuery}
                gatewaySelection={gatewaySelection}
                onGatewaySelectionChange={setGatewaySelection}
                shopOnlyInvoicable={shopOnlyInvoicable}
                onShopOnlyInvoicableChange={(next) => {
                  setShopOnlyInvoicable(next);
                  setShopPage(1);
                }}
                shopPage={shopPage}
                onShopPageChange={setShopPage}
                shopQuery={shopOrdersQuery}
                shopSelection={shopSelection}
                onShopSelectionChange={setShopSelection}
                onSingleApplyGateway={(order) => {
                  setApplyOrders([fromGatewayOrder(order)]);
                  setApplyOpen(true);
                }}
                onSingleApplyShop={(order) => {
                  setApplyOrders([fromShopOrder(order)]);
                  setApplyOpen(true);
                }}
                supportTicketsEnabled={support.enabled}
                onOpenPreCutoffTicket={openPreCutoffTicket}
              />
            </>
          )}
        </div>

        {/* 底部吸顶合并开票栏 */}
        {signedIn && selectedCount > 0 && (
          <div
            data-testid="lk-invoice-merge-bar"
            className="sticky bottom-3 mx-[30px] flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-[var(--lk-line)] bg-[color-mix(in_srgb,var(--lk-page)_94%,transparent)] px-4 py-3 shadow-lg backdrop-blur-md [@media(prefers-reduced-transparency:reduce)]:bg-[var(--lk-page)] [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none"
          >
            <span className="lk-num text-[13.5px] font-bold text-[var(--lk-ink-1)]">
              {t("luchikey.invoices.orders.selectedBar", {
                count: selectedCount,
                amount: formatCny(selectedTotal, locale),
                defaultValue: `已选 ${selectedCount} 笔，合计 ${formatCny(selectedTotal, locale)}`,
              })}
            </span>
            <div className="flex items-center gap-2">
              <PillButton
                size="sm"
                variant="muted"
                onClick={() => {
                  if (source === "gateway") setGatewaySelection(new Map());
                  else setShopSelection(new Map());
                }}
              >
                {t("luchikey.invoices.orders.clearSelection", {
                  defaultValue: "清空",
                })}
              </PillButton>
              <PillButton
                size="sm"
                disabled={!summary?.enabled}
                onClick={openApplyWithCurrentSelection}
              >
                {t("luchikey.invoices.orders.mergeApply", {
                  defaultValue: "合并开票",
                })}
              </PillButton>
            </div>
          </div>
        )}
      </div>

      {/* 各类原生对话框 */}
      <InvoiceProfilesDialog
        open={profilesOpen}
        onOpenChange={setProfilesOpen}
      />

      {summary && (
        <InvoiceApplyDialog
          open={applyOpen}
          source={source}
          summary={summary}
          initialOrders={applyOrders}
          latestInvoice={latestInvoice}
          onOpenChange={setApplyOpen}
          onOpenProfiles={() => setProfilesOpen(true)}
          onCreated={(created, submitted) => {
            setApplyOpen(false);
            if (submitted?.source === "gateway" && submitted.gatewayIds) {
              const submittedSet = new Set(submitted.gatewayIds);
              setGatewaySelection((prev) => {
                const next = new Map(prev);
                submittedSet.forEach((id) => next.delete(id));
                return next;
              });
            } else if (submitted?.source === "shop" && submitted.shopOrderNos) {
              const submittedSet = new Set(submitted.shopOrderNos);
              setShopSelection((prev) => {
                const next = new Map(prev);
                submittedSet.forEach((no) => next.delete(no));
                return next;
              });
            } else {
              setGatewaySelection(new Map());
              setShopSelection(new Map());
            }
            if (created.status === "awaiting_fee_payment") {
              setFeePayInvoice(created);
            }
          }}
        />
      )}

      <InvoiceFeePayDialog
        invoice={feePayInvoice}
        onClose={() => setFeePayInvoice(null)}
        onPaid={() => {
          setFeePayInvoice(null);
          refreshAll();
        }}
      />

      <InvoiceDetailDialog
        invoiceId={detailTarget?.id ?? null}
        summaryRow={detailTarget}
        cancelling={cancellingId !== null && cancellingId === detailTarget?.id}
        onClose={() => setDetailTarget(null)}
        onPayFee={(inv) => {
          setDetailTarget(null);
          setFeePayInvoice(inv);
        }}
        onEditHeader={(inv) => {
          setDetailTarget(null);
          setEditTarget(inv);
        }}
        onCancel={(inv) => setCancelTarget(inv)}
      />

      <InvoiceEditDialog
        invoice={editTarget}
        itemSuggestions={summary?.config.items}
        onClose={() => setEditTarget(null)}
        onUpdated={() => refreshAll()}
      />

      <ConfirmDialog
        isOpen={cancelTarget !== null}
        title={t("luchikey.invoices.list.cancelTitle", {
          defaultValue: "确认取消开票申请？",
        })}
        message={t("luchikey.invoices.list.cancelMessage", {
          defaultValue:
            "取消后所选订单将立即释放，可重新选择合并开票。已支付的手续费将按规则退回。",
        })}
        confirmText={t("luchikey.invoices.list.cancelConfirm", {
          defaultValue: "确认取消",
        })}
        cancelText={t("luchikey.invoices.list.keepInvoice", {
          defaultValue: "暂不取消",
        })}
        variant="destructive"
        zIndex="top"
        pending={cancellingId !== null}
        onConfirm={async () => {
          if (cancelTarget) await handleConfirmCancel(cancelTarget);
        }}
        onCancel={() => {
          if (cancellingId === null) setCancelTarget(null);
        }}
      />
    </>
  );
}

function InvoiceListCard({
  locale,
  statusFilter,
  onStatusFilterChange,
  invoiceNoQuery,
  debouncedInvoiceNo,
  onInvoiceNoQueryChange,
  page,
  onPageChange,
  query,
  cancellingId,
  downloadingKey,
  onPayFee,
  onDetail,
  onEdit,
  onCancel,
  onDownload,
}: {
  locale: string;
  statusFilter: InvoiceStatus | "";
  onStatusFilterChange: (next: InvoiceStatus | "") => void;
  invoiceNoQuery: string;
  debouncedInvoiceNo: string;
  onInvoiceNoQueryChange: (next: string) => void;
  page: number;
  onPageChange: (page: number) => void;
  query: ReturnType<typeof useInvoiceList>;
  cancellingId: number | null;
  downloadingKey: string | null;
  onPayFee: (inv: Invoice) => void;
  onDetail: (inv: Invoice) => void;
  onEdit: (inv: Invoice) => void;
  onCancel: (inv: Invoice) => void;
  onDownload: (inv: Invoice, kind: InvoiceFileKind) => void;
}) {
  const { t } = useTranslation();
  const data = query.data;
  const items = data?.items ?? [];
  const totalPages = Math.max(1, data?.pages ?? 1);

  return (
    <section
      aria-labelledby="lk-invoice-list-heading"
      className="lk-panel flex flex-col gap-3 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="lk-invoice-list-heading"
          className="m-0 text-[15px] font-extrabold text-[var(--lk-ink-1)]"
        >
          {t("luchikey.invoices.list.title", { defaultValue: "我的开票记录" })}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex items-center">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-[var(--lk-ink-3)]"
            />
            <input
              type="search"
              aria-label={t("luchikey.invoices.list.searchLabel", {
                defaultValue: "按申请单号搜索",
              })}
              placeholder={t("luchikey.invoices.list.searchPlaceholder", {
                defaultValue: "申请单号（如 INV-...）",
              })}
              value={invoiceNoQuery}
              onChange={(e) => onInvoiceNoQueryChange(e.target.value)}
              className="lk-num h-8 w-[220px] rounded-full border border-[color:var(--lk-control-border)] bg-[var(--lk-page)] pe-7 ps-8 text-[12.5px] text-[var(--lk-ink-1)] placeholder:text-[var(--lk-ink-3)] hover:border-[color:var(--lk-ink-3)] focus:border-[var(--lk-link)] focus:outline-none"
            />
            {invoiceNoQuery && (
              <button
                type="button"
                aria-label={t("luchikey.invoices.list.clearSearch", {
                  defaultValue: "清除搜索",
                })}
                onClick={() => onInvoiceNoQueryChange("")}
                className="absolute end-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill)] hover:text-[var(--lk-ink-1)]"
              >
                <X aria-hidden="true" className="h-3 w-3" />
              </button>
            )}
          </div>
          <Select
            value={statusFilter === "" ? "__all__" : statusFilter}
            onValueChange={(next) =>
              onStatusFilterChange(
                next === "__all__" ? "" : (next as InvoiceStatus),
              )
            }
          >
            <SelectTrigger
              aria-label={t("luchikey.invoices.list.filterLabel", {
                defaultValue: "按状态筛选",
              })}
              className="h-8 w-auto min-w-[116px] gap-1.5 rounded-full border border-[color:var(--lk-control-border)] bg-[var(--lk-page)] px-3 text-[12.5px] font-medium text-[var(--lk-ink-1)] hover:border-[color:var(--lk-ink-3)]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="rounded-2xl p-1 shadow-v7-lg">
              <SelectItem value="__all__" className="rounded-xl py-2">
                {t("luchikey.invoices.status.all", {
                  defaultValue: "全部状态",
                })}
              </SelectItem>
              {INVOICE_STATUSES.map((st) => (
                <SelectItem key={st} value={st} className="rounded-xl py-2">
                  {invoiceStatusLabel(t, st)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {query.isError ? (
        <div className="flex flex-col gap-2">
          <FormErrorAlert>{relayErrorMessage(t, query.error)}</FormErrorAlert>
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
      ) : query.isLoading ? (
        <div aria-hidden="true" className="flex flex-col gap-2">
          {[0, 1].map((i) => (
            <div
              key={i}
              className="h-[68px] rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
          {debouncedInvoiceNo
            ? t("luchikey.invoices.list.emptySearch", {
                defaultValue: "没有找到匹配的开票记录",
              })
            : statusFilter
              ? t("luchikey.invoices.list.emptyFiltered", {
                  defaultValue: "当前状态下暂无开票记录",
                })
              : t("luchikey.invoices.list.empty", {
                  defaultValue: "暂无开票记录",
                })}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((inv) => {
            const canEdit =
              inv.status === "awaiting_fee_payment" || inv.status === "pending";
            const isIssued = inv.status === "issued";
            return (
              <li
                key={inv.id}
                className="lk-row flex flex-col gap-2 px-3.5 py-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[14px] font-bold text-[var(--lk-ink-1)]">
                        {inv.title}
                      </span>
                      <InvoiceStatusPill status={inv.status} />
                      <InvoiceSourceBadge source={inv.sourceType} />
                      {inv.includeFee && (
                        <StatusPill tone="off" dot={false} size="sm">
                          {t("luchikey.invoices.list.includeFeeBadge", {
                            defaultValue: "含手续费",
                          })}
                        </StatusPill>
                      )}
                      <FeeRefundStatusPill status={inv.feeRefundStatus} />
                    </div>
                    <div className="lk-num flex flex-wrap items-center gap-x-2 text-[12px] text-[var(--lk-ink-3)]">
                      <span>{inv.invoiceNo}</span>
                      <span>·</span>
                      <span>
                        {t("luchikey.invoices.list.mergedCount", {
                          count: inv.orderCount,
                          defaultValue: `合并 ${inv.orderCount} 笔订单`,
                        })}
                      </span>
                      <span>·</span>
                      <span>{formatDateTime(inv.createdAt, locale)}</span>
                    </div>
                    {inv.reason && (
                      <p className="m-0 text-[12px] font-medium text-[var(--lk-danger-fg)]">
                        {inv.reason}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-col items-end">
                    <span className="lk-num text-[16px] font-extrabold text-[var(--lk-ink-1)]">
                      {formatCny(inv.amount, locale)}
                    </span>
                    {inv.fee > 0 && (
                      <span className="lk-num text-[11.5px] text-[var(--lk-ink-3)]">
                        {t("luchikey.invoices.list.feeTag", {
                          fee: formatCny(inv.fee, locale),
                          defaultValue: `手续费 ${formatCny(inv.fee, locale)}`,
                        })}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  {inv.status === "awaiting_fee_payment" && (
                    <PillButton size="sm" onClick={() => onPayFee(inv)}>
                      {t("luchikey.invoices.list.payFeeAction", {
                        defaultValue: "继续支付手续费",
                      })}
                    </PillButton>
                  )}
                  <PillButton
                    size="sm"
                    variant="outline"
                    onClick={() => onDetail(inv)}
                  >
                    {t("luchikey.invoices.list.detailAction", {
                      defaultValue: "详情",
                    })}
                  </PillButton>
                  {canEdit && (
                    <>
                      <PillButton
                        size="sm"
                        variant="ghost"
                        onClick={() => onEdit(inv)}
                      >
                        {t("luchikey.invoices.list.editAction", {
                          defaultValue: "修改抬头",
                        })}
                      </PillButton>
                      <PillButton
                        size="sm"
                        variant="ghost"
                        loading={cancellingId === inv.id}
                        disabled={cancellingId !== null}
                        onClick={() => onCancel(inv)}
                      >
                        {inv.status === "awaiting_fee_payment"
                          ? t("luchikey.invoices.list.cancelAction", {
                              defaultValue: "取消申请",
                            })
                          : t("luchikey.invoices.list.withdrawAction", {
                              defaultValue: "撤回",
                            })}
                      </PillButton>
                    </>
                  )}
                  {isIssued && inv.files.includes("pdf") && (
                    <PillButton
                      size="sm"
                      variant="soft"
                      icon={Download}
                      loading={downloadingKey === `${inv.id}:pdf`}
                      disabled={downloadingKey !== null}
                      onClick={() => onDownload(inv, "pdf")}
                    >
                      {t("luchikey.invoices.list.downloadPdf", {
                        defaultValue: "下载 PDF",
                      })}
                    </PillButton>
                  )}
                  {isIssued && inv.files.includes("original") && (
                    <PillButton
                      size="sm"
                      variant="outline"
                      icon={Download}
                      loading={downloadingKey === `${inv.id}:original`}
                      disabled={downloadingKey !== null}
                      onClick={() => onDownload(inv, "original")}
                    >
                      {t("luchikey.invoices.list.downloadOriginal", {
                        defaultValue: "下载原件",
                      })}
                    </PillButton>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-end gap-2 pt-1">
          <PillButton
            size="sm"
            variant="muted"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            {t("luchikey.invoices.list.prevPage", { defaultValue: "上一页" })}
          </PillButton>
          <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
            {t("luchikey.invoices.list.pageInfo", {
              page,
              pages: totalPages,
              defaultValue: `第 ${page} / ${totalPages} 页`,
            })}
          </span>
          <PillButton
            size="sm"
            variant="muted"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
          >
            {t("luchikey.invoices.list.nextPage", { defaultValue: "下一页" })}
          </PillButton>
        </div>
      )}
    </section>
  );
}

function InvoiceOrderPickerCard({
  locale,
  source,
  startAt,
  endAt,
  enabled,
  maxOrders,
  gatewayState,
  onGatewayStateChange,
  gatewayPage,
  onGatewayPageChange,
  gatewayQuery,
  gatewaySelection,
  onGatewaySelectionChange,
  shopOnlyInvoicable,
  onShopOnlyInvoicableChange,
  shopPage,
  onShopPageChange,
  shopQuery,
  shopSelection,
  onShopSelectionChange,
  onSingleApplyGateway,
  onSingleApplyShop,
  supportTicketsEnabled,
  onOpenPreCutoffTicket,
}: {
  locale: string;
  source: InvoiceSourceType;
  startAt: string;
  endAt: string;
  enabled: boolean;
  maxOrders: number;
  gatewayState: "" | "eligible" | "invoiced";
  onGatewayStateChange: (next: "" | "eligible" | "invoiced") => void;
  gatewayPage: number;
  onGatewayPageChange: (page: number) => void;
  gatewayQuery: ReturnType<typeof useInvoiceOrders>;
  gatewaySelection: Map<number, InvoiceOrder>;
  onGatewaySelectionChange: (next: Map<number, InvoiceOrder>) => void;
  shopOnlyInvoicable: boolean;
  onShopOnlyInvoicableChange: (next: boolean) => void;
  shopPage: number;
  onShopPageChange: (page: number) => void;
  shopQuery: ReturnType<typeof useShopBridgeOrders>;
  shopSelection: Map<string, ShopBridgeOrder>;
  onShopSelectionChange: (next: Map<string, ShopBridgeOrder>) => void;
  onSingleApplyGateway: (order: InvoiceOrder) => void;
  onSingleApplyShop: (order: ShopBridgeOrder) => void;
  supportTicketsEnabled: boolean;
  onOpenPreCutoffTicket: (
    orderLabel: string,
    amountText: string,
    paidAtText?: string | null,
  ) => void;
}) {
  const { t } = useTranslation();
  const startAtBanner = startAt.trim() ? (
    <div
      data-testid="lk-invoice-start-at-banner"
      className="flex items-start gap-2 rounded-[14px] bg-[var(--lk-fill)] px-3.5 py-2 text-[12px] leading-[18px] text-[var(--lk-ink-2)]"
    >
      <Info
        aria-hidden="true"
        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--lk-ink-3)]"
      />
      <span className="lk-num">
        {t("luchikey.invoices.orders.startAtBanner", {
          date: formatDateTime(startAt, locale),
          defaultValue: `仅支持 ${formatDateTime(startAt, locale)} 之后支付完成的订单自助开票；更早的历史订单可提交工单人工处理。`,
        })}
      </span>
    </div>
  ) : null;
  const trimmedEndAt = endAt.trim();
  const endAtMs = trimmedEndAt ? Date.parse(trimmedEndAt) : Number.NaN;
  const shopCutoffEnded = Number.isFinite(endAtMs) && Date.now() >= endAtMs;
  const endAtBanner =
    source === "shop" && trimmedEndAt ? (
      <div
        role="status"
        data-testid="lk-invoice-shop-end-at-banner"
        className="flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3.5 py-2 text-[12px] leading-[18px] text-[var(--lk-status-warn-fg)] forced-colors:border forced-colors:border-[CanvasText]"
      >
        {shopCutoffEnded ? (
          <TriangleAlert
            aria-hidden="true"
            className="mt-0.5 h-3.5 w-3.5 shrink-0"
          />
        ) : (
          <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        )}
        <span className="lk-num">
          {shopCutoffEnded
            ? t("luchikey.invoices.orders.shopEndAtEndedBanner", {
                date: formatDateTime(trimmedEndAt, locale),
                defaultValue: `官方代充订单自助开票已于 ${formatDateTime(trimmedEndAt, locale)} 截止，该时间及之后支付的订单不再支持自助开票。`,
              })
            : t("luchikey.invoices.orders.shopEndAtUpcomingBanner", {
                date: formatDateTime(trimmedEndAt, locale),
                defaultValue: `官方代充订单自助开票仅覆盖 ${formatDateTime(trimmedEndAt, locale)}（不含）之前支付完成的订单，届时后支付的订单暂不支持自助开票。`,
              })}
        </span>
      </div>
    ) : null;

  if (source === "gateway") {
    const items = gatewayQuery.data?.items ?? [];
    const eligibleOnPage = items.filter((o) => o.eligible);
    const allPageSelected =
      eligibleOnPage.length > 0 &&
      eligibleOnPage.every((o) => gatewaySelection.has(o.id));
    const totalPages = Math.max(1, gatewayQuery.data?.pages ?? 1);

    const togglePageAll = () => {
      const next = new Map(gatewaySelection);
      if (allPageSelected) {
        eligibleOnPage.forEach((o) => next.delete(o.id));
      } else {
        for (const o of eligibleOnPage) {
          if (next.size >= maxOrders) break;
          next.set(o.id, o);
        }
      }
      onGatewaySelectionChange(next);
    };

    return (
      <section
        aria-labelledby="lk-invoice-orders-heading"
        className="lk-panel flex flex-col gap-3 p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="lk-invoice-orders-heading"
            className="m-0 text-[15px] font-extrabold text-[var(--lk-ink-1)]"
          >
            {t("luchikey.invoices.orders.title", {
              defaultValue: "可开票与历史订单",
            })}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <ChipGroup
              ariaLabel={t("luchikey.invoices.orders.gatewayFilterLabel", {
                defaultValue: "筛选订单",
              })}
              value={gatewayState}
              onChange={onGatewayStateChange}
              options={[
                {
                  value: "",
                  label: t("luchikey.invoices.orders.stateAll", {
                    defaultValue: "全部",
                  }),
                },
                {
                  value: "eligible",
                  label: t("luchikey.invoices.orders.stateEligible", {
                    defaultValue: "可开票",
                  }),
                },
                {
                  value: "invoiced",
                  label: t("luchikey.invoices.orders.stateInvoiced", {
                    defaultValue: "已申请",
                  }),
                },
              ]}
            />
            {eligibleOnPage.length > 0 && (
              <PillButton size="sm" variant="outline" onClick={togglePageAll}>
                {allPageSelected
                  ? t("luchikey.invoices.orders.unselectPageEligible", {
                      defaultValue: "取消本页全选",
                    })
                  : t("luchikey.invoices.orders.selectPageEligible", {
                      defaultValue: "本页全选可开票",
                    })}
              </PillButton>
            )}
          </div>
        </div>

        {startAtBanner}

        {gatewayQuery.isError ? (
          <div className="flex flex-col gap-2">
            <FormErrorAlert>
              {relayErrorMessage(t, gatewayQuery.error)}
            </FormErrorAlert>
            <PillButton
              size="sm"
              variant="outline"
              className="self-start"
              loading={gatewayQuery.isFetching}
              onClick={() => void gatewayQuery.refetch()}
            >
              {t("common.retry")}
            </PillButton>
          </div>
        ) : gatewayQuery.isLoading ? (
          <div aria-hidden="true" className="flex flex-col gap-2">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="h-[60px] rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
              />
            ))}
          </div>
        ) : items.length === 0 ? (
          <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
            {t("luchikey.invoices.orders.empty", {
              defaultValue: "暂无可展示订单",
            })}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {items.map((order) => {
              const checked = gatewaySelection.has(order.id);
              const blockedText = order.eligible
                ? ""
                : invoiceBlockedReasonText(t, order.blockedReason);
              return (
                <li
                  key={order.id}
                  className="lk-row flex flex-wrap items-center gap-3 px-3.5 py-2.5"
                >
                  <input
                    type="checkbox"
                    aria-label={order.outTradeNo || `#${order.id}`}
                    checked={checked}
                    disabled={
                      !order.eligible ||
                      (!checked && gatewaySelection.size >= maxOrders)
                    }
                    onChange={() => {
                      const next = new Map(gatewaySelection);
                      if (next.has(order.id)) next.delete(order.id);
                      else if (next.size < maxOrders) next.set(order.id, order);
                      onGatewaySelectionChange(next);
                    }}
                    className="ui-checkbox shrink-0"
                  />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="lk-num text-[13.5px] font-bold text-[var(--lk-ink-1)]">
                        {formatCny(order.payAmount, locale)}
                      </span>
                      <span className="text-[12px] text-[var(--lk-ink-2)]">
                        {methodLabel(t, order.paymentType)}
                      </span>
                      {order.eligible ? (
                        <StatusPill tone="ok" size="sm">
                          {t("luchikey.invoices.orders.eligibleBadge", {
                            defaultValue: "可开票",
                          })}
                        </StatusPill>
                      ) : order.invoiceStatus ? (
                        <InvoiceStatusPill status={order.invoiceStatus} />
                      ) : null}
                    </div>
                    <span className="lk-num truncate text-[11.5px] text-[var(--lk-ink-3)]">
                      #{order.id} · {order.outTradeNo} ·{" "}
                      {formatDateTime(order.paidAt ?? order.createdAt, locale)}
                    </span>
                    {blockedText && (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--lk-ink-3)]">
                        <span>
                          {blockedText}
                          {order.invoiceNo ? `（${order.invoiceNo}）` : ""}
                        </span>
                        {supportTicketsEnabled &&
                          isBeforeCutoffBlockedReason(order.blockedReason) && (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenPreCutoffTicket(
                                  order.outTradeNo || `#${order.id}`,
                                  formatCny(order.payAmount, locale),
                                  formatDateTime(
                                    order.paidAt ?? order.createdAt,
                                    locale,
                                  ),
                                )
                              }
                              className="inline-flex items-center font-semibold text-[var(--lk-link)] underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
                            >
                              {t("luchikey.invoices.orders.submitTicket", {
                                defaultValue: "提交工单",
                              })}
                            </button>
                          )}
                      </div>
                    )}
                  </div>
                  {order.eligible && enabled && (
                    <PillButton
                      size="sm"
                      variant="soft"
                      onClick={() => onSingleApplyGateway(order)}
                    >
                      {t("luchikey.invoices.orders.singleApply", {
                        defaultValue: "开票",
                      })}
                    </PillButton>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-end gap-2 pt-1">
            <PillButton
              size="sm"
              variant="muted"
              disabled={gatewayPage <= 1}
              onClick={() => onGatewayPageChange(gatewayPage - 1)}
            >
              {t("luchikey.invoices.list.prevPage", { defaultValue: "上一页" })}
            </PillButton>
            <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.invoices.list.pageInfo", {
                page: gatewayPage,
                pages: totalPages,
                defaultValue: `第 ${gatewayPage} / ${totalPages} 页`,
              })}
            </span>
            <PillButton
              size="sm"
              variant="muted"
              disabled={gatewayPage >= totalPages}
              onClick={() => onGatewayPageChange(gatewayPage + 1)}
            >
              {t("luchikey.invoices.list.nextPage", { defaultValue: "下一页" })}
            </PillButton>
          </div>
        )}
      </section>
    );
  }

  // Shop orders picker
  const items = shopQuery.data?.items ?? [];
  const eligibleOnPage = items.filter((o) => o.invoiceEligible);
  const allPageSelected =
    eligibleOnPage.length > 0 &&
    eligibleOnPage.every((o) => shopSelection.has(o.orderNo));
  const totalPages = Math.max(1, shopQuery.data?.pages ?? 1);

  const toggleShopPageAll = () => {
    const next = new Map(shopSelection);
    if (allPageSelected) {
      eligibleOnPage.forEach((o) => next.delete(o.orderNo));
    } else {
      for (const o of eligibleOnPage) {
        if (next.size >= maxOrders) break;
        next.set(o.orderNo, o);
      }
    }
    onShopSelectionChange(next);
  };

  return (
    <section
      aria-labelledby="lk-invoice-orders-heading"
      className="lk-panel flex flex-col gap-3 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="lk-invoice-orders-heading"
          className="m-0 text-[15px] font-extrabold text-[var(--lk-ink-1)]"
        >
          {t("luchikey.invoices.orders.title", {
            defaultValue: "可开票与历史订单",
          })}
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer items-center gap-1.5 text-[12.5px] font-medium text-[var(--lk-ink-2)]">
            <input
              type="checkbox"
              checked={shopOnlyInvoicable}
              onChange={(e) => onShopOnlyInvoicableChange(e.target.checked)}
              className="ui-checkbox shrink-0"
            />
            <span>
              {t("luchikey.invoices.orders.invoicableOnly", {
                defaultValue: "仅看可开票",
              })}
            </span>
          </label>
          {eligibleOnPage.length > 0 && (
            <PillButton size="sm" variant="outline" onClick={toggleShopPageAll}>
              {allPageSelected
                ? t("luchikey.invoices.orders.unselectPageEligible", {
                    defaultValue: "取消本页全选",
                  })
                : t("luchikey.invoices.orders.selectPageEligible", {
                    defaultValue: "本页全选可开票",
                  })}
            </PillButton>
          )}
        </div>
      </div>

      {startAtBanner}
      {endAtBanner}

      {shopQuery.isError ? (
        <div className="flex flex-col gap-2">
          <FormErrorAlert>
            {relayErrorMessage(t, shopQuery.error)}
          </FormErrorAlert>
          <PillButton
            size="sm"
            variant="outline"
            className="self-start"
            loading={shopQuery.isFetching}
            onClick={() => void shopQuery.refetch()}
          >
            {t("common.retry")}
          </PillButton>
        </div>
      ) : shopQuery.isLoading ? (
        <div aria-hidden="true" className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-[60px] rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.invoices.orders.empty", {
            defaultValue: "暂无可展示订单",
          })}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((order) => {
            const checked = shopSelection.has(order.orderNo);
            const firstProduct = order.products[0];
            const productSummary = firstProduct
              ? `${firstProduct.title}${order.products.length > 1 ? ` ${t("luchikey.invoices.orders.moreProducts", { count: order.products.length - 1, defaultValue: `+${order.products.length - 1} 件商品` })}` : ""}`
              : order.orderNo;
            const blockedText = order.invoiceEligible
              ? ""
              : invoiceBlockedReasonText(t, order.invoiceBlockedReason);
            const paymentFeeAmount = order.paymentFeeAmount ?? 0;

            return (
              <li
                key={order.orderNo}
                className="lk-row flex flex-wrap items-center gap-3 px-3.5 py-2.5"
              >
                <input
                  type="checkbox"
                  aria-label={order.orderNo}
                  checked={checked}
                  disabled={
                    !order.invoiceEligible ||
                    (!checked && shopSelection.size >= maxOrders)
                  }
                  onChange={() => {
                    const next = new Map(shopSelection);
                    if (next.has(order.orderNo)) next.delete(order.orderNo);
                    else if (next.size < maxOrders)
                      next.set(order.orderNo, order);
                    onShopSelectionChange(next);
                  }}
                  className="ui-checkbox shrink-0"
                />
                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-[13.5px] font-bold text-[var(--lk-ink-1)]">
                      {productSummary}
                    </span>
                    <span className="lk-num text-[13px] font-extrabold text-[var(--lk-ink-1)]">
                      {formatCny(order.totalAmount, locale)}
                    </span>
                    {order.invoiceEligible ? (
                      <StatusPill tone="ok" size="sm">
                        {t("luchikey.invoices.orders.eligibleBadge", {
                          defaultValue: "可开票",
                        })}
                      </StatusPill>
                    ) : order.invoiceStatus ? (
                      <InvoiceStatusPill status={order.invoiceStatus} />
                    ) : null}
                  </div>
                  <span className="lk-num truncate text-[11.5px] text-[var(--lk-ink-3)]">
                    {order.orderNo}
                    {order.paidAt
                      ? ` · ${formatDateTime(order.paidAt, locale)}`
                      : ""}
                    {paymentFeeAmount > 0
                      ? ` · ${t("luchikey.invoices.orders.paymentFeeNote", {
                          fee: formatCny(paymentFeeAmount, locale),
                          defaultValue: `含支付渠道费 ${formatCny(paymentFeeAmount, locale)}`,
                        })}`
                      : ""}
                    {order.invoiceNo ? ` · ${order.invoiceNo}` : ""}
                  </span>
                  {blockedText && (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--lk-ink-3)]">
                      <span>{blockedText}</span>
                      {supportTicketsEnabled &&
                        isBeforeCutoffBlockedReason(
                          order.invoiceBlockedReason,
                        ) && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenPreCutoffTicket(
                                order.orderNo,
                                formatCny(order.totalAmount, locale),
                                order.paidAt
                                  ? formatDateTime(order.paidAt, locale)
                                  : null,
                              )
                            }
                            className="inline-flex items-center font-semibold text-[var(--lk-link)] underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
                          >
                            {t("luchikey.invoices.orders.submitTicket", {
                              defaultValue: "提交工单",
                            })}
                          </button>
                        )}
                    </div>
                  )}
                </div>
                {order.invoiceEligible && enabled && (
                  <PillButton
                    size="sm"
                    variant="soft"
                    onClick={() => onSingleApplyShop(order)}
                  >
                    {t("luchikey.invoices.orders.singleApply", {
                      defaultValue: "开票",
                    })}
                  </PillButton>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-end gap-2 pt-1">
          <PillButton
            size="sm"
            variant="muted"
            disabled={shopPage <= 1}
            onClick={() => onShopPageChange(shopPage - 1)}
          >
            {t("luchikey.invoices.list.prevPage", { defaultValue: "上一页" })}
          </PillButton>
          <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
            {t("luchikey.invoices.list.pageInfo", {
              page: shopPage,
              pages: totalPages,
              defaultValue: `第 ${shopPage} / ${totalPages} 页`,
            })}
          </span>
          <PillButton
            size="sm"
            variant="muted"
            disabled={shopPage >= totalPages}
            onClick={() => onShopPageChange(shopPage + 1)}
          >
            {t("luchikey.invoices.list.nextPage", { defaultValue: "下一页" })}
          </PillButton>
        </div>
      )}
    </section>
  );
}
