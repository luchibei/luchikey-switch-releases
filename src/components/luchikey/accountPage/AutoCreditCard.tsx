import { useContext, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, CreditCard } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import { useMountedRef } from "@/hooks/useMountedRef";
import { fetchAutoCredit, type AutoCreditEntry } from "@/lib/api/relayBilling";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { PaymentCenterContext } from "../wallet/payment/PaymentCenterContext";
import { AccountRow } from "./parts";

export const ACCOUNT_AUTO_CREDIT_QUERY_KEY = [
  "luchikey-relay",
  "billing",
  "auto-credit-summary",
] as const;

/**
 * 账号与安全页上的自动信用额度摘要（`GET /api/v1/user/auto-credit`）：
 * 仅当账号启用自动信用额度、存在待抵扣欠款或有历史记录时展示，避免打扰未使用的普通用户。
 */
export function AutoCreditCard() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const { signedIn, reportError } = useRelayAccount();
  const paymentCenter = useContext(PaymentCenterContext);
  const [expanded, setExpanded] = useState(false);
  const [extraEntries, setExtraEntries] = useState<AutoCreditEntry[]>([]);
  const [nextBeforeId, setNextBeforeId] = useState<number | null>(null);
  const [hasMoreExtra, setHasMoreExtra] = useState<boolean | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useMountedRef();
  const panelId = useId();

  const query = useQuery({
    queryKey: ACCOUNT_AUTO_CREDIT_QUERY_KEY,
    queryFn: () => fetchAutoCredit(),
    enabled: signedIn,
    staleTime: 60_000,
    retry: false,
  });

  const dataUpdatedAtRef = useRef(query.dataUpdatedAt);
  dataUpdatedAtRef.current = query.dataUpdatedAt;

  // 缓存刷新后丢弃旧翻页结果，避免与新一轮首页记录重复或错位
  useEffect(() => {
    setExtraEntries([]);
    setNextBeforeId(null);
    setHasMoreExtra(null);
  }, [query.dataUpdatedAt]);

  const data = query.data;
  if (
    !data ||
    (!data.enabled && data.outstanding <= 0 && data.entries.length === 0)
  ) {
    return null;
  }

  const seenIds = new Set<number>();
  const allEntries: AutoCreditEntry[] = [];
  for (const entry of [...data.entries, ...extraEntries]) {
    if (seenIds.has(entry.id)) continue;
    seenIds.add(entry.id);
    allEntries.push(entry);
  }
  const canLoadMore = hasMoreExtra ?? data.hasMore;
  const cursor = nextBeforeId ?? data.nextBeforeId;

  const loadMore = async () => {
    if (!canLoadMore || !cursor || loadingMore || inFlightRef.current) return;
    inFlightRef.current = true;
    setLoadingMore(true);
    const target = captureProfileTarget(queryClient);
    const startedUpdatedAt = dataUpdatedAtRef.current;
    try {
      const page = await fetchAutoCredit({ beforeId: cursor });
      if (
        !mountedRef.current ||
        !isSameSessionTarget(queryClient, target) ||
        dataUpdatedAtRef.current !== startedUpdatedAt
      ) {
        return;
      }
      setExtraEntries((prev) => [...prev, ...page.entries]);
      setNextBeforeId(page.nextBeforeId);
      setHasMoreExtra(page.hasMore);
    } catch (error) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      reportError?.(error);
      toast.error(
        t("luchikey.accountPage.autoCredit.loadMoreFailed", {
          reason: relayErrorMessage(t, error),
          defaultValue: "加载更多信用额度记录失败：{{reason}}",
        }),
      );
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setLoadingMore(false);
    }
  };

  return (
    <div data-testid="lk-account-auto-credit">
      <AccountRow
        icon={CreditCard}
        tone={data.outstanding > 0 ? "amber" : "blue"}
        title={t("luchikey.accountPage.autoCredit.title")}
        hint={t("luchikey.accountPage.autoCredit.hint")}
        trailing={
          <div className="flex flex-wrap items-center gap-2">
            {data.outstanding > 0 && paymentCenter && (
              <PillButton
                type="button"
                size="sm"
                variant="soft"
                onClick={() => paymentCenter.openTopUp()}
              >
                {t("luchikey.accountPage.autoCredit.repayTopUp")}
              </PillButton>
            )}
            <PillButton
              type="button"
              size="sm"
              variant="outline"
              aria-expanded={expanded}
              aria-controls={panelId}
              onClick={() => setExpanded((prev) => !prev)}
            >
              <span>
                {expanded
                  ? t("luchikey.accountPage.autoCredit.hideDetails")
                  : t("luchikey.accountPage.autoCredit.showDetails")}
              </span>
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  "h-3.5 w-3.5 motion-safe:transition-transform",
                  expanded && "rotate-180",
                )}
              />
            </PillButton>
          </div>
        }
      >
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={data.enabled ? "ok" : "off"} size="sm">
              {data.enabled
                ? t("luchikey.accountPage.autoCredit.enabled")
                : t("luchikey.accountPage.autoCredit.disabled")}
            </StatusPill>
            <StatusPill
              tone={data.outstanding > 0 ? "warn" : "info"}
              dot={false}
              size="sm"
            >
              {data.outstanding > 0
                ? t("luchikey.accountPage.autoCredit.outstanding", {
                    amount: formatUsd(data.outstanding, locale),
                  })
                : t("luchikey.accountPage.autoCredit.noOutstanding")}
            </StatusPill>
          </div>

          {expanded && (
            <div
              id={panelId}
              data-testid="lk-account-auto-credit-list"
              className="flex flex-col gap-1.5 pt-1"
            >
              {allEntries.length === 0 ? (
                <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
                  {t("luchikey.accountPage.autoCredit.emptyEntries")}
                </p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {allEntries.map((entry) => (
                    <li
                      key={entry.id}
                      className="lk-panel flex flex-wrap items-center justify-between gap-2 rounded-[12px] px-3 py-2 text-[12.5px]"
                    >
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="lk-num font-bold text-[var(--lk-ink-1)]">
                          {formatUsd(entry.amount, locale)}
                        </span>
                        <span className="lk-num text-[11.5px] text-[var(--lk-ink-3)]">
                          {entry.settledAt
                            ? t("luchikey.accountPage.autoCredit.settledAt", {
                                time: formatDateTime(entry.settledAt, locale),
                              })
                            : formatDateTime(entry.createdAt, locale)}
                        </span>
                      </div>
                      <StatusPill
                        tone={entry.status === "settled" ? "ok" : "warn"}
                        size="sm"
                      >
                        {entry.status === "settled"
                          ? t("luchikey.accountPage.autoCredit.statusSettled")
                          : t("luchikey.accountPage.autoCredit.statusPending")}
                      </StatusPill>
                    </li>
                  ))}
                </ul>
              )}
              {canLoadMore && cursor && (
                <PillButton
                  type="button"
                  size="sm"
                  variant="ghost"
                  loading={loadingMore}
                  className="self-start"
                  onClick={() => void loadMore()}
                >
                  {t("luchikey.accountPage.autoCredit.loadMore")}
                </PillButton>
              )}
            </div>
          )}
        </div>
      </AccountRow>
    </div>
  );
}
