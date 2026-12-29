import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  FileText,
  Gift,
  KeyRound,
  RefreshCw,
  Store,
} from "lucide-react";
import {
  ChipGroup,
  DialogHeading,
  FIELD_CLASS,
  FormErrorAlert,
  PillButton,
  StatusPill,
  useCopyFeedback,
  type StatusTone,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  claimShopGuestOrder,
  fetchShopBridgeOrders,
  normalizeGuestOrderNo,
  type ShopBridgeOrder,
} from "@/lib/api/relayShopBridge";
import { settingsApi } from "@/lib/api/settings";
import { formatDateTime } from "@/lib/luchikey/format";
import { formatPayAmount } from "@/lib/luchikey/payment";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { shopUrlFor } from "@/lib/luchikey/shopUrl";
import { subscribeWindowFocus } from "@/lib/windowActivity";
import { toast } from "@/lib/toast";
import { useOptionalRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { useRelaySignedIn } from "../../account/queries";
import {
  invoiceBlockedReasonText,
  invoiceStatusLabel,
  invoiceStatusTone,
} from "../../invoices/invoiceFormat";
import { openInvoicesPage } from "../../invoices/invoiceIntent";
import { invoiceQueryKeys } from "../../invoices/invoiceQueries";
import { openShop } from "../openShop";
import { extractRedeemCode } from "../redeemCode";
import { requestRedeemWithCode } from "../redeemIntent";

const PAGE_SIZE = 20;
const FOCUS_REFETCH_THROTTLE_MS = 15_000;

interface FulfillmentEntry {
  raw: string;
  redeemCode: string | null;
}

function shopOrderTone(status: string): StatusTone {
  const code = status.trim().toLowerCase();
  if (code === "completed" || code === "delivered") {
    return "ok";
  }
  if (
    code === "paid" ||
    code === "processing" ||
    code === "delivering" ||
    code === "fulfilling" ||
    code === "pending" ||
    code === "pending_payment" ||
    code === "paying"
  ) {
    return "info";
  }
  if (code === "failed") return "exhausted";
  if (code === "partially_delivered" || code.includes("refund")) return "warn";
  return "off";
}

function shopOrderStatusLabel(t: TFunction, status: string): string {
  const code = status.trim().toLowerCase();
  switch (code) {
    case "completed":
      return t("luchikey.shopOrders.statusPaid", { defaultValue: "已完成" });
    case "paid":
      return t("luchikey.shopOrders.statusAwaitingDelivery", {
        defaultValue: "待发货",
      });
    case "processing":
      return t("luchikey.shopOrders.statusProcessing", {
        defaultValue: "处理中",
      });
    case "delivering":
    case "fulfilling":
      return t("luchikey.shopOrders.statusDelivering", {
        defaultValue: "发货中",
      });
    case "partially_delivered":
      return t("luchikey.shopOrders.statusPartiallyDelivered", {
        defaultValue: "部分发货",
      });
    case "delivered":
      return t("luchikey.shopOrders.statusDelivered", {
        defaultValue: "已发货",
      });
    case "pending":
    case "pending_payment":
    case "paying":
      return t("luchikey.shopOrders.statusPending", { defaultValue: "待支付" });
    case "refunding":
      return t("luchikey.shopOrders.statusRefunding", {
        defaultValue: "退款中",
      });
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
    case "failed":
      return t("luchikey.shopOrders.statusFailed", { defaultValue: "失败" });
    default:
      return status;
  }
}

function isFulfilledOrderStatus(status: string): boolean {
  const code = status.trim().toLowerCase();
  return code === "completed" || code === "delivered";
}

function isBalanceRedeemableOrder(order: ShopBridgeOrder): boolean {
  return (
    !(order.redemptionKind ?? "").trim() && !(order.redemptionUrl ?? "").trim()
  );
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
  return (order.fulfillmentPayload ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => ({
      raw: line,
      redeemCode: balanceRedeemable ? extractRedeemCode(line) : null,
    }));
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
  const [invoicableOnly, setInvoicableOnly] = useState(false);
  const [claimOpen, setClaimOpen] = useState(false);

  const openGuestOrders = () => {
    const dark =
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark");
    const guestUrl = shopUrlFor({
      dark,
      language: locale,
      relayHostOrUrl: relayOrigin,
      path: "guest/orders",
    });
    void settingsApi.openExternal(guestUrl).catch(() => {
      toast.error(t("luchikey.shop.openFailed", { url: guestUrl }));
    });
  };

  const query = useInfiniteQuery({
    queryKey: ["luchikey-relay", "shop-bridge", "orders", invoicableOnly],
    queryFn: ({ pageParam }) =>
      fetchShopBridgeOrders({
        page: pageParam,
        pageSize: PAGE_SIZE,
        ...(invoicableOnly ? { invoicableOnly: true } : {}),
      }),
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

  const lastFocusRefetchRef = useRef(0);
  const refetchRef = useRef(query.refetch);
  refetchRef.current = query.refetch;
  useEffect(() => {
    if (!signedIn) return;
    lastFocusRefetchRef.current = Date.now();
    return subscribeWindowFocus(() => {
      const now = Date.now();
      if (now - lastFocusRefetchRef.current < FOCUS_REFETCH_THROTTLE_MS) return;
      lastFocusRefetchRef.current = now;
      void refetchRef.current();
    });
  }, [signedIn]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChipGroup
          ariaLabel={t("luchikey.shopOrders.filterLabel", {
            defaultValue: "筛选商店订单",
          })}
          value={invoicableOnly ? "invoicable" : "all"}
          onChange={(v) => setInvoicableOnly(v === "invoicable")}
          options={[
            {
              value: "all",
              label: t("luchikey.shopOrders.filterAll", {
                defaultValue: "全部",
              }),
            },
            {
              value: "invoicable",
              label: t("luchikey.shopOrders.filterInvoicable", {
                defaultValue: "仅看可开票",
              }),
            },
          ]}
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <PillButton
            size="sm"
            variant="outline"
            icon={KeyRound}
            onClick={() => setClaimOpen(true)}
          >
            {t("luchikey.shopOrders.claimGuest.trigger", {
              defaultValue: "认领游客订单",
            })}
          </PillButton>
          <PillButton
            size="sm"
            variant="ghost"
            icon={ArrowUpRight}
            onClick={openGuestOrders}
          >
            {t("luchikey.walletMoney.shopExtra.guestOrdersAction")}
          </PillButton>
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
              <div className="flex flex-col gap-1">
                <p className="m-0 text-[13px] leading-5 text-[var(--lk-ink-2)]">
                  {t("luchikey.shopOrders.unavailable", {
                    defaultValue: "官方代充商店服务暂时不可用，请稍后重试。",
                  })}
                </p>
                <p className="m-0 text-[12px] leading-[18px] text-[var(--lk-ink-3)]">
                  {t("luchikey.shopOrders.unavailableGuide", {
                    defaultValue:
                      "你仍可直接前往官方商店网站查看历史订单、提取卡密或查询游客订单。",
                  })}
                </p>
              </div>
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
                variant="white"
                icon={ArrowUpRight}
                onClick={() => openShop(t, locale, relayOrigin)}
              >
                {t("luchikey.shopOrders.goToShop", {
                  defaultValue: "前往官方商店",
                })}
              </PillButton>
              <PillButton
                size="sm"
                variant="outline"
                icon={ArrowUpRight}
                onClick={openGuestOrders}
              >
                {t("luchikey.walletMoney.shopExtra.guestOrdersAction")}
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
        <div className="flex flex-col items-center gap-2 py-8 text-center">
          <p className="m-0 text-[13px] text-[var(--lk-ink-3)]">
            {invoicableOnly
              ? t("luchikey.shopOrders.emptyInvoicable", {
                  defaultValue: "暂无可开票的商店订单",
                })
              : t("luchikey.shopOrders.empty", {
                  defaultValue: "暂无商店订单",
                })}
          </p>
          <p className="m-0 max-w-[380px] text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
            {t("luchikey.walletMoney.shopExtra.guestOrdersHint")}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <PillButton
              size="sm"
              variant="soft"
              icon={KeyRound}
              onClick={() => setClaimOpen(true)}
            >
              {t("luchikey.shopOrders.claimGuest.trigger", {
                defaultValue: "认领游客订单",
              })}
            </PillButton>
            <PillButton
              size="sm"
              variant="outline"
              icon={ArrowUpRight}
              onClick={openGuestOrders}
            >
              {t("luchikey.walletMoney.shopExtra.guestOrdersAction")}
            </PillButton>
          </div>
        </div>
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

      {query.isError && items.length > 0 && (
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
            loading={query.isFetchingNextPage || query.isFetching}
            onClick={() =>
              void (query.isFetchNextPageError
                ? query.fetchNextPage()
                : query.refetch())
            }
          >
            {t("common.retry")}
          </PillButton>
        </div>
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
      <ClaimGuestOrderDialog open={claimOpen} onOpenChange={setClaimOpen} />
    </div>
  );
}

function ClaimGuestOrderDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const relayAccount = useOptionalRelayAccount();
  const orderNoId = useId();
  const emailId = useId();
  const passwordId = useId();
  const errorId = useId();
  const [orderNo, setOrderNo] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [guestPassword, setGuestPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const resetForm = () => {
    setOrderNo("");
    setGuestEmail("");
    setGuestPassword("");
    setError(null);
  };

  useEffect(() => {
    if (!open) {
      resetForm();
    }
  }, [open]);

  const handleOpenChange = (next: boolean) => {
    if (!next && inFlightRef.current) return;
    if (!next) resetForm();
    onOpenChange(next);
  };

  const handleSubmit = async () => {
    if (inFlightRef.current || submitting) return;
    const trimmedOrderNo = normalizeGuestOrderNo(orderNo);
    const trimmedEmail = guestEmail.trim().toLowerCase();
    if (!trimmedOrderNo || !trimmedEmail || !guestPassword) {
      setError(
        t("luchikey.shopOrders.claimGuest.required", {
          defaultValue: "请填写完整的订单号、下单邮箱和查单密码",
        }),
      );
      return;
    }
    const target = captureProfileTarget(queryClient);
    inFlightRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await claimShopGuestOrder({
        orderNo: trimmedOrderNo,
        guestEmail: trimmedEmail,
        guestPassword,
      });
      if (!isSameSessionTarget(queryClient, target)) return;
      void queryClient.invalidateQueries({
        queryKey: ["luchikey-relay", "shop-bridge", "orders"],
      });
      void queryClient.invalidateQueries({
        queryKey: invoiceQueryKeys.shopOrdersAll,
      });
      toast.success(
        t("luchikey.shopOrders.claimGuest.success", {
          orderNo: trimmedOrderNo,
          defaultValue: `已认领订单 ${trimmedOrderNo}`,
        }),
      );
      if (mountedRef.current) {
        resetForm();
        onOpenChange(false);
      }
    } catch (err) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      setError(relayErrorMessage(t, err));
      relayAccount?.reportError(err);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-[440px]"
        data-testid="lk-claim-guest-order-dialog"
      >
        <DialogHeading
          icon={KeyRound}
          tone="blue"
          title={t("luchikey.shopOrders.claimGuest.title", {
            defaultValue: "认领游客订单",
          })}
          description={t("luchikey.shopOrders.claimGuest.description", {
            defaultValue:
              "输入在官方代充商店以游客身份下单时的订单号、邮箱和查单密码，将订单绑定到当前账号。查单密码仅用于本次校验，不会被保存。",
          })}
        />
        <form
          noValidate
          className="flex min-h-0 flex-auto flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
          <div className="flex min-h-0 flex-auto flex-col gap-3 overflow-y-auto px-7 py-2">
            <div className="flex flex-col gap-1">
              <label
                htmlFor={orderNoId}
                className="text-[12.5px] font-semibold text-[var(--lk-ink-2)]"
              >
                {t("luchikey.shopOrders.claimGuest.orderNoLabel", {
                  defaultValue: "商店订单号",
                })}
              </label>
              <input
                id={orderNoId}
                type="text"
                autoComplete="off"
                disabled={submitting}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                value={orderNo}
                onChange={(event) => {
                  setOrderNo(event.target.value);
                  if (error) setError(null);
                }}
                placeholder={t(
                  "luchikey.shopOrders.claimGuest.orderNoPlaceholder",
                  { defaultValue: "请输入订单号" },
                )}
                className={`${FIELD_CLASS} lk-num h-9 text-[13px]`}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label
                htmlFor={emailId}
                className="text-[12.5px] font-semibold text-[var(--lk-ink-2)]"
              >
                {t("luchikey.shopOrders.claimGuest.emailLabel", {
                  defaultValue: "下单邮箱",
                })}
              </label>
              <input
                id={emailId}
                type="email"
                autoComplete="off"
                disabled={submitting}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                value={guestEmail}
                onChange={(event) => {
                  setGuestEmail(event.target.value);
                  if (error) setError(null);
                }}
                placeholder={t(
                  "luchikey.shopOrders.claimGuest.emailPlaceholder",
                  {
                    defaultValue: "请输入下单时填写的邮箱",
                  },
                )}
                className={`${FIELD_CLASS} h-9 text-[13px]`}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label
                htmlFor={passwordId}
                className="text-[12.5px] font-semibold text-[var(--lk-ink-2)]"
              >
                {t("luchikey.shopOrders.claimGuest.passwordLabel", {
                  defaultValue: "查单密码",
                })}
              </label>
              <input
                id={passwordId}
                type="password"
                autoComplete="off"
                disabled={submitting}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                value={guestPassword}
                onChange={(event) => {
                  setGuestPassword(event.target.value);
                  if (error) setError(null);
                }}
                placeholder={t(
                  "luchikey.shopOrders.claimGuest.passwordPlaceholder",
                  { defaultValue: "请输入查单密码" },
                )}
                className={`${FIELD_CLASS} h-9 text-[13px]`}
              />
            </div>
            {error && <FormErrorAlert id={errorId}>{error}</FormErrorAlert>}
          </div>
          <div className="flex flex-shrink-0 flex-wrap items-center justify-end gap-2 border-t border-[var(--lk-line)] px-7 pb-6 pt-4">
            <PillButton
              type="button"
              variant="muted"
              disabled={submitting}
              onClick={() => handleOpenChange(false)}
            >
              {t("common.cancel", { defaultValue: "取消" })}
            </PillButton>
            <PillButton
              type="submit"
              loading={submitting}
              disabled={submitting}
            >
              {t("luchikey.shopOrders.claimGuest.submit", {
                defaultValue: "确认认领",
              })}
            </PillButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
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
  const [revealed, setRevealed] = useState(false);

  // Never keep the previous card code unmasked if a refresh replaces this slot
  useEffect(() => {
    setRevealed(false);
  }, [entry.raw]);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--lk-fill)] px-3 py-2">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-[11px] font-medium text-[var(--lk-ink-3)]">
          {t("luchikey.shopOrders.cardCodeLabel", {
            defaultValue: "发卡卡密",
          })}
        </span>
        <code
          className={`lk-num text-[12.5px] font-bold text-[var(--lk-ink-1)] ${
            revealed ? "break-all whitespace-normal" : "truncate"
          }`}
        >
          {revealed ? entry.raw : "•••• •••• ••••"}
        </code>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <PillButton
          size="sm"
          variant="ghost"
          icon={revealed ? EyeOff : Eye}
          aria-expanded={revealed}
          onClick={() => setRevealed((prev) => !prev)}
        >
          {revealed
            ? t("luchikey.shopOrders.hideCode", { defaultValue: "隐藏卡密" })
            : t("luchikey.shopOrders.revealCode", { defaultValue: "显示卡密" })}
        </PillButton>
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

function isSmsRedemption(
  order: ShopBridgeOrder,
  safeUrl: string | null,
): boolean {
  const kind = (order.redemptionKind ?? "").trim().toLowerCase();
  if (kind === "sms" || kind === "sms_vip996") return true;
  if (!safeUrl) return false;
  try {
    return new URL(safeUrl).hostname.toLowerCase() === "sms.vip996.pro";
  } catch {
    return false;
  }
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
  const copyAll = useCopyFeedback();
  const fulfilled = isFulfilledOrderStatus(order.status);
  const fulfillmentEntries = fulfilled ? extractFulfillmentEntries(order) : [];
  const safeRedemptionUrl = fulfilled
    ? parseSafeHttpsUrl(order.redemptionUrl)
    : null;
  const redemptionActionLabel = isSmsRedemption(order, safeRedemptionUrl)
    ? t("luchikey.walletMoney.shopExtra.openSmsRedemption")
    : t("luchikey.walletMoney.shopExtra.openRechargeRedemption");

  const productSummary = order.products
    .map((item) => {
      const name = (item.title || item.slug || "").trim();
      if (!name) return "";
      return item.quantity > 1 ? `${name} ×${item.quantity}` : name;
    })
    .filter(Boolean)
    .join(" / ");
  const title = productSummary || order.orderNo;

  const blockedHint =
    !order.invoiceEligible && !order.invoiceNo && order.invoiceBlockedReason
      ? invoiceBlockedReasonText(t, order.invoiceBlockedReason)
      : "";
  const hasInvoiceAction =
    order.invoiceEligible || Boolean(order.invoiceNo || order.invoiceStatus);
  const showFooter = Boolean(blockedHint) || hasInvoiceAction;
  const showPaymentFee =
    Number.isFinite(order.paymentFeeAmount) && order.paymentFeeAmount > 0;
  const showWalletPaid =
    Number.isFinite(order.walletPaidAmount) && order.walletPaidAmount > 0;
  const showRefunded =
    (Number.isFinite(order.refundedAmount) && order.refundedAmount > 0) ||
    order.hasRefundRecord;

  const invoicePillStatus = order.invoiceStatus
    ? invoiceStatusLabel(t, order.invoiceStatus)
    : (order.invoiceNo ?? "");

  return (
    <li className="lk-row flex flex-col gap-2 px-3.5 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            title={title}
            className="truncate text-[13.5px] font-bold text-[var(--lk-ink-1)]"
          >
            {title}
          </span>
          <div className="lk-num flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-[var(--lk-ink-3)]">
            <span className="font-semibold text-[var(--lk-ink-1)]">
              {formatPayAmount(order.totalAmount, order.currency, locale)}
            </span>
            <span>·</span>
            <button
              type="button"
              aria-label={t("luchikey.coupons.orders.copyNo", {
                no: order.orderNo,
              })}
              title={t("luchikey.coupons.orders.copyNo", { no: order.orderNo })}
              onClick={() =>
                void orderCopy.copy(order.orderNo, {
                  successMessage: t("luchikey.coupons.orders.copied"),
                  errorMessage: t("luchikey.coupons.orders.copyFailed", {
                    no: order.orderNo,
                  }),
                })
              }
              className="-mx-1 inline-flex min-h-[20px] items-center gap-1 rounded-full px-1 hover:text-[var(--lk-ink-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
            >
              <span>{order.orderNo}</span>
              {orderCopy.copied ? (
                <Check aria-hidden="true" className="h-3 w-3 shrink-0" />
              ) : (
                <Copy aria-hidden="true" className="h-3 w-3 shrink-0" />
              )}
            </button>
            <span>·</span>
            <span>
              {formatDateTime(order.paidAt ?? order.createdAt, locale)}
            </span>
          </div>
          {(showPaymentFee || showWalletPaid || showRefunded) && (
            <div className="lk-num flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px]">
              {showPaymentFee && (
                <span className="text-[var(--lk-ink-3)]">
                  {t("luchikey.shopOrders.paymentFee", {
                    fee: formatPayAmount(
                      order.paymentFeeAmount,
                      order.currency,
                      locale,
                    ),
                    defaultValue: `含支付渠道费 ${formatPayAmount(order.paymentFeeAmount, order.currency, locale)}`,
                  })}
                </span>
              )}
              {showWalletPaid && (
                <span className="text-[var(--lk-ink-3)]">
                  {t("luchikey.shopOrders.walletPaid", {
                    amount: formatPayAmount(
                      order.walletPaidAmount,
                      order.currency,
                      locale,
                    ),
                    defaultValue: `钱包支付 ${formatPayAmount(order.walletPaidAmount, order.currency, locale)}`,
                  })}
                </span>
              )}
              {showRefunded && (
                <span className="font-medium text-[var(--lk-danger-fg)]">
                  {order.refundedAmount > 0
                    ? t("luchikey.shopOrders.refundedAmount", {
                        amount: formatPayAmount(
                          order.refundedAmount,
                          order.currency,
                          locale,
                        ),
                        defaultValue: `已退 ${formatPayAmount(order.refundedAmount, order.currency, locale)}`,
                      })
                    : t("luchikey.shopOrders.hasRefundRecord", {
                        defaultValue: "有退款记录",
                      })}
                </span>
              )}
            </div>
          )}
        </div>
        <StatusPill tone={shopOrderTone(order.status)} size="sm">
          {shopOrderStatusLabel(t, order.status)}
        </StatusPill>
      </div>

      {fulfillmentEntries.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {fulfillmentEntries.length > 1 && (
            <div className="flex justify-end">
              <PillButton
                size="sm"
                variant="outline"
                icon={copyAll.copied ? Check : Copy}
                onClick={() =>
                  void copyAll.copy(
                    fulfillmentEntries.map((entry) => entry.raw).join("\n"),
                    {
                      successMessage: t(
                        "luchikey.walletMoney.shopExtra.copiedAllCodes",
                        { count: fulfillmentEntries.length },
                      ),
                      errorMessage: t("luchikey.invoices.detail.copyFailed", {
                        defaultValue: "复制失败",
                      }),
                    },
                  )
                }
              >
                {t("luchikey.walletMoney.shopExtra.copyAllCodes", {
                  count: fulfillmentEntries.length,
                })}
              </PillButton>
            </div>
          )}
          {fulfillmentEntries.map((entry, idx) => (
            <FulfillmentEntryRow
              key={`${order.orderNo}-code-${idx}`}
              entry={entry}
              onClose={onClose}
            />
          ))}
        </div>
      )}

      {(showFooter || safeRedemptionUrl) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {blockedHint ? (
            <span className="text-[11.5px] text-[var(--lk-ink-3)]">
              {blockedHint}
            </span>
          ) : (
            <span />
          )}
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {safeRedemptionUrl && (
              <PillButton
                size="sm"
                variant="soft"
                icon={ArrowUpRight}
                onClick={() =>
                  void settingsApi.openExternal(safeRedemptionUrl).catch(() => {
                    toast.error(
                      t("luchikey.shopOrders.openRedemptionFailed", {
                        url: safeRedemptionUrl,
                        defaultValue: `无法打开激活链接，请在浏览器中打开 ${safeRedemptionUrl}`,
                      }),
                    );
                  })
                }
              >
                {redemptionActionLabel}
              </PillButton>
            )}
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
                aria-label={t("luchikey.shopOrders.viewInvoiceAria", {
                  status: invoicePillStatus,
                  defaultValue: `查看发票：${invoicePillStatus}`,
                })}
                onClick={() => {
                  onClose();
                  openInvoicesPage(
                    order.invoiceNo
                      ? { invoiceNo: order.invoiceNo }
                      : { source: "shop" },
                  );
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
                    status: invoicePillStatus,
                    defaultValue: `发票 · ${invoicePillStatus}`,
                  })}
                </StatusPill>
              </button>
            ) : null}
          </div>
        </div>
      )}
    </li>
  );
}
