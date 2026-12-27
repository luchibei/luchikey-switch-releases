import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useInfiniteQuery,
  useIsFetching,
  useQueryClient,
} from "@tanstack/react-query";
import { RefreshCw, ScrollText } from "lucide-react";
import {
  ChipGroup,
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  PillButton,
  SegmentedSwitch,
  StatusPill,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  fetchAutoCredit,
  fetchBalanceEvents,
  type AutoCreditEntry,
  type BalanceEvent,
} from "@/lib/api/relayBilling";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { retryTransient, useRelaySignedIn } from "../account/queries";
import { maskRedeemCode } from "./redeemHistoryText";

const PAGE_SIZE = 20;

const BALANCE_EVENT_TYPES = [
  "",
  "balance",
  "admin_balance",
  "affiliate_balance",
  "auto_credit",
  "invoice_fee",
  "subscription",
] as const;

type BalanceEventFilter = (typeof BALANCE_EVENT_TYPES)[number];
export type LedgerTab = "balance" | "autoCredit";

const TYPE_DEFAULTS: Record<string, string> = {
  "": "全部",
  balance: "余额充值",
  admin_balance: "管理员调额",
  affiliate_balance: "返利转余额",
  auto_credit: "信用额抵扣",
  invoice_fee: "开票手续费",
  subscription: "套餐订阅",
  concurrency: "并发额度",
  admin_concurrency: "管理员并发",
};

function isConcurrencyEventType(type: string): boolean {
  return type === "concurrency" || type === "admin_concurrency";
}

interface BillingLedgerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 打开时默认定位的页签（例如从 Auto-Credit 欠款提示条直达「信用额 / 自动抵扣」） */
  initialTab?: LedgerTab;
}

/**
 * 账单明细对话框（`GET /user/balance-events` 与 `GET /user/auto-credit`）：
 * 统一展示充值、签到、抽奖、返利、退款、开票扣费、管理员调整以及信用额自动抵扣历史。
 */
export function BillingLedgerDialog({
  open,
  onOpenChange,
  initialTab = "balance",
}: BillingLedgerDialogProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<LedgerTab>(initialTab);
  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-[620px]"
        data-testid="lk-billing-ledger-dialog"
      >
        <DialogHeading
          icon={ScrollText}
          tone="navy"
          title={t("luchikey.billingLedger.title", {
            defaultValue: "账单明细",
          })}
          description={t("luchikey.billingLedger.subtitle", {
            defaultValue: "查看余额变动明细与信用额自动抵扣记录",
          })}
        />

        {open && <BillingLedgerBody tab={tab} onTabChange={setTab} />}

        <DialogActions>
          <PillButton variant="muted" onClick={() => onOpenChange(false)}>
            {t("common.close")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

function BillingLedgerBody({
  tab,
  onTabChange,
}: {
  tab: LedgerTab;
  onTabChange: (tab: LedgerTab) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const activeQueryKey =
    tab === "balance"
      ? (["luchikey-relay", "billing", "balance-events"] as const)
      : (["luchikey-relay", "billing", "auto-credit"] as const);
  const fetchingCount = useIsFetching({ queryKey: activeQueryKey });

  return (
    <div className="flex max-h-[min(62vh,540px)] flex-col gap-3 overflow-y-auto px-7 py-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <SegmentedSwitch
            ariaLabel={t("luchikey.billingLedger.tabsLabel", {
              defaultValue: "账单分类",
            })}
            value={tab}
            onChange={onTabChange}
            fullWidth
            options={[
              {
                value: "balance",
                label: t("luchikey.billingLedger.tabBalance", {
                  defaultValue: "余额变动",
                }),
              },
              {
                value: "autoCredit",
                label: t("luchikey.billingLedger.tabAutoCredit", {
                  defaultValue: "信用额 / 自动抵扣",
                }),
              },
            ]}
          />
        </div>
        <PillButton
          size="sm"
          variant="muted"
          icon={RefreshCw}
          className="shrink-0"
          loading={fetchingCount > 0}
          onClick={() =>
            void queryClient.invalidateQueries({
              queryKey: activeQueryKey,
            })
          }
        >
          {t("luchikey.home.refresh")}
        </PillButton>
      </div>
      {tab === "balance" ? <BalanceEventsPane /> : <AutoCreditPane />}
    </div>
  );
}

function BalanceEventsPane() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const signedIn = useRelaySignedIn();
  const [typeFilter, setTypeFilter] = useState<BalanceEventFilter>("");

  const query = useInfiniteQuery({
    queryKey: ["luchikey-relay", "billing", "balance-events", typeFilter],
    queryFn: ({ pageParam }) =>
      fetchBalanceEvents({
        page: pageParam,
        pageSize: PAGE_SIZE,
        type: typeFilter || undefined,
      }),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page < last.pages ? last.page + 1 : undefined,
    enabled: signedIn,
    staleTime: 20_000,
    retry: retryTransient,
  });

  const items = useMemo(() => {
    const seen = new Set<number>();
    const list: BalanceEvent[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        list.push(item);
      }
    }
    return list;
  }, [query.data?.pages]);

  const totalRecharged = query.data?.pages[0]?.totalRecharged ?? 0;
  const typeLabel = (code: string) =>
    t(`luchikey.billingLedger.types.${code || "all"}`, {
      defaultValue: TYPE_DEFAULTS[code] ?? code,
    });

  return (
    <div className="flex flex-col gap-3">
      <ChipGroup
        ariaLabel={t("luchikey.billingLedger.filterLabel", {
          defaultValue: "变动类型",
        })}
        value={typeFilter}
        onChange={setTypeFilter}
        options={BALANCE_EVENT_TYPES.map((tp) => ({
          value: tp,
          label: typeLabel(tp),
        }))}
      />

      {totalRecharged > 0 && (
        <div className="lk-panel flex items-center justify-between px-3.5 py-2 text-[12.5px]">
          <span className="text-[var(--lk-ink-3)]">
            {t("luchikey.billingLedger.totalRecharged", {
              amount: formatUsd(totalRecharged, locale),
              defaultValue: `累计充值 ${formatUsd(totalRecharged, locale)}`,
            })}
          </span>
        </div>
      )}

      {query.isError && items.length === 0 ? (
        <div className="flex flex-col gap-2">
          <FormErrorAlert>
            {t("luchikey.billingLedger.loadFailed", {
              error: relayErrorMessage(t, query.error),
              defaultValue: `账单加载失败：${relayErrorMessage(t, query.error)}`,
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
      ) : query.isLoading ? (
        <div aria-hidden="true" className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-[58px] rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="m-0 py-8 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.billingLedger.emptyBalance", {
            defaultValue: "暂无余额变动记录",
          })}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((ev) => {
            const positive = ev.amount >= 0;
            const statusLower = ev.status?.toLowerCase() ?? "";
            const failedOrCancelled =
              statusLower === "failed" || statusLower === "cancelled";
            const pendingStatus = statusLower === "pending";
            const sign = failedOrCancelled ? "" : positive ? "+" : "-";
            const amountText = isConcurrencyEventType(ev.type)
              ? `${sign}${Math.round(Math.abs(ev.amount))}`
              : `${sign}${formatUsd(Math.abs(ev.amount), locale)}`;
            const amountColor = failedOrCancelled
              ? "text-[var(--lk-ink-3)] line-through"
              : pendingStatus && positive
                ? "text-[var(--lk-status-warn-fg)]"
                : positive
                  ? "text-[var(--lk-status-ok-fg)]"
                  : "text-[var(--lk-danger-fg)]";
            return (
              <li
                key={ev.id}
                className="lk-row flex items-center justify-between gap-3 px-3.5 py-2.5"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <StatusPill
                      tone={
                        failedOrCancelled
                          ? "off"
                          : pendingStatus && positive
                            ? "warn"
                            : positive
                              ? "ok"
                              : "warn"
                      }
                      dot={false}
                      size="sm"
                    >
                      {typeLabel(ev.type)}
                    </StatusPill>
                    {ev.status && (
                      <StatusPill
                        tone={
                          statusLower === "failed" ||
                          statusLower === "cancelled"
                            ? "exhausted"
                            : statusLower === "pending"
                              ? "warn"
                              : "off"
                        }
                        dot={false}
                        size="sm"
                      >
                        {t(
                          `luchikey.walletMoney.billingStatus.${statusLower}`,
                          { defaultValue: ev.status },
                        )}
                      </StatusPill>
                    )}
                    {ev.groupName && (
                      <span className="truncate text-[12px] font-medium text-[var(--lk-ink-2)]">
                        {ev.groupName}
                      </span>
                    )}
                    {ev.code && (
                      <span className="lk-num truncate text-[12px] text-[var(--lk-ink-3)]">
                        {maskRedeemCode(ev.code)}
                      </span>
                    )}
                  </div>
                  {ev.notes && (
                    <span className="truncate text-[12px] text-[var(--lk-ink-2)]">
                      {ev.notes}
                    </span>
                  )}
                  <span className="lk-num text-[11.5px] text-[var(--lk-ink-3)]">
                    {formatDateTime(ev.usedAt ?? ev.createdAt, locale)}
                  </span>
                </div>
                <span
                  className={`lk-num shrink-0 text-[14.5px] font-extrabold ${amountColor}`}
                >
                  {amountText}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {query.isError && items.length > 0 && (
        <div className="flex flex-col gap-2">
          <FormErrorAlert>
            {t("luchikey.billingLedger.loadFailed", {
              error: relayErrorMessage(t, query.error),
              defaultValue: `账单加载失败：${relayErrorMessage(t, query.error)}`,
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
          {t("luchikey.billingLedger.loadMore", { defaultValue: "加载更多" })}
        </PillButton>
      )}
    </div>
  );
}

function AutoCreditPane() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const signedIn = useRelaySignedIn();

  const query = useInfiniteQuery({
    queryKey: ["luchikey-relay", "billing", "auto-credit"],
    queryFn: ({ pageParam }) => fetchAutoCredit({ beforeId: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) =>
      last.hasMore && last.nextBeforeId ? last.nextBeforeId : undefined,
    enabled: signedIn,
    staleTime: 20_000,
    retry: retryTransient,
  });

  const firstPage = query.data?.pages[0];
  const entries = useMemo(() => {
    const seen = new Set<number>();
    const list: AutoCreditEntry[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const entry of page.entries) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        list.push(entry);
      }
    }
    return list;
  }, [query.data?.pages]);

  return (
    <div className="flex flex-col gap-3">
      {firstPage && (
        <div className="lk-panel flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <StatusPill tone={firstPage.enabled ? "ok" : "off"}>
            {firstPage.enabled
              ? t("luchikey.billingLedger.autoCreditEnabled", {
                  defaultValue: "已启用自动抵扣",
                })
              : t("luchikey.billingLedger.autoCreditDisabled", {
                  defaultValue: "未启用自动抵扣",
                })}
          </StatusPill>
          <span className="lk-num text-[13px] font-bold text-[var(--lk-ink-1)]">
            {t("luchikey.billingLedger.outstanding", {
              amount: formatUsd(firstPage.outstanding, locale),
              defaultValue: `当前待抵扣 ${formatUsd(firstPage.outstanding, locale)}`,
            })}
          </span>
        </div>
      )}

      {query.isError && entries.length === 0 ? (
        <div className="flex flex-col gap-2">
          <FormErrorAlert>
            {t("luchikey.billingLedger.loadFailed", {
              error: relayErrorMessage(t, query.error),
              defaultValue: `账单加载失败：${relayErrorMessage(t, query.error)}`,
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
      ) : query.isLoading ? (
        <div aria-hidden="true" className="flex flex-col gap-2">
          {[0, 1].map((i) => (
            <div
              key={i}
              className="h-[54px] rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          ))}
        </div>
      ) : entries.length === 0 ? (
        <p className="m-0 py-8 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.billingLedger.emptyAutoCredit", {
            defaultValue: "暂无信用额自动抵扣记录",
          })}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="lk-row flex items-center justify-between gap-3 px-3.5 py-2.5"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <StatusPill
                    tone={entry.status === "settled" ? "ok" : "warn"}
                    size="sm"
                  >
                    {entry.status === "settled"
                      ? t("luchikey.billingLedger.statusSettled", {
                          defaultValue: "已抵扣",
                        })
                      : t("luchikey.billingLedger.statusPending", {
                          defaultValue: "待抵扣",
                        })}
                  </StatusPill>
                  <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
                    #{entry.id}
                  </span>
                </div>
                <span className="lk-num text-[11.5px] text-[var(--lk-ink-3)]">
                  {formatDateTime(entry.createdAt, locale)}
                  {entry.settledAt
                    ? ` · ${t("luchikey.billingLedger.settledAt", {
                        time: formatDateTime(entry.settledAt, locale),
                        defaultValue: `抵扣于 ${formatDateTime(entry.settledAt, locale)}`,
                      })}`
                    : ""}
                </span>
              </div>
              <span className="lk-num shrink-0 text-[14.5px] font-extrabold text-[var(--lk-ink-1)]">
                {formatUsd(entry.amount, locale)}
              </span>
            </li>
          ))}
        </ul>
      )}

      {query.isError && entries.length > 0 && (
        <div className="flex flex-col gap-2">
          <FormErrorAlert>
            {t("luchikey.billingLedger.loadFailed", {
              error: relayErrorMessage(t, query.error),
              defaultValue: `账单加载失败：${relayErrorMessage(t, query.error)}`,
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
          {t("luchikey.billingLedger.loadMore", { defaultValue: "加载更多" })}
        </PillButton>
      )}
    </div>
  );
}
