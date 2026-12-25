import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { CheckCircle2, Clock, Coins, RotateCw, Save } from "lucide-react";
import {
  FIELD_CLASS,
  FormErrorAlert,
  PillButton,
  StatTile,
  StatusPill,
} from "@/components/luchikey/kit";
import {
  AGENT_MAX_SELL_MULTIPLIER,
  affiliateApi,
  type AgentGroupRate,
  type AgentSettlement,
} from "@/lib/api/relayAffiliate";
import { formatDateTime } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import {
  retryTransient,
  usePublicSettings,
  useRelaySignedIn,
} from "../account/queries";

const AGENT_SETTLEMENTS_PAGE_SIZE = 50;
const AGENT_STALE_MS = 30_000;

export const agentQueryKeys = {
  groups: ["luchikey-relay", "affiliate", "agent-groups"] as const,
  totals: ["luchikey-relay", "affiliate", "agent-totals"] as const,
  settlements: ["luchikey-relay", "affiliate", "agent-settlements"] as const,
};

/** 代理佣金金额（保留 2–8 位小数，避免小额用量分润被四舍五入为 $0.00） */
export function formatAgentUsd(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const sign = safe < 0 ? "-" : "";
  const abs = Math.abs(safe);
  const fixed8 = abs.toFixed(8);
  const [intPart, decPart = "00"] = fixed8.split(".");
  const trimmed = decPart.replace(/0+$/, "");
  const frac = trimmed.length >= 2 ? trimmed : decPart.slice(0, 2);
  return `${sign}$${intPart}.${frac}`;
}

export function formatAgentMultiplier(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return String(Number(value.toFixed(6)));
}

export function validateAgentSellMultiplier(
  raw: string,
  purchaseMultiplier: number,
): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  if (parsed < purchaseMultiplier || parsed > AGENT_MAX_SELL_MULTIPLIER) {
    return null;
  }
  return Math.round(parsed * 1_000_000) / 1_000_000;
}

/**
 * 代理商分销面板：佣金汇总、各分组对外售价倍率管理、客户用量分润与退款冲正结算流水。
 */
export function AgentResellerSection() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const signedIn = useRelaySignedIn();
  const publicSettings = usePublicSettings();
  const queryClient = useQueryClient();
  const readOnly =
    publicSettings.isSuccess &&
    publicSettings.data.agentResellerEnabled === false;

  const groupsQuery = useQuery({
    queryKey: agentQueryKeys.groups,
    queryFn: () => affiliateApi.agentGroups(),
    enabled: signedIn,
    staleTime: AGENT_STALE_MS,
    retry: retryTransient,
  });

  const totalsQuery = useQuery({
    queryKey: agentQueryKeys.totals,
    queryFn: () => affiliateApi.agentTotals(),
    enabled: signedIn,
    staleTime: AGENT_STALE_MS,
    retry: retryTransient,
  });

  const settlementsQuery = useInfiniteQuery({
    queryKey: agentQueryKeys.settlements,
    queryFn: ({ pageParam }) =>
      affiliateApi.agentSettlements({
        limit: AGENT_SETTLEMENTS_PAGE_SIZE,
        beforeId: pageParam,
      }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (lastPage) => {
      if (lastPage.length < AGENT_SETTLEMENTS_PAGE_SIZE) return undefined;
      const lastId = lastPage[lastPage.length - 1]?.id;
      return lastId && lastId > 0 ? lastId : undefined;
    },
    enabled: signedIn,
    staleTime: AGENT_STALE_MS,
    retry: retryTransient,
  });

  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [savingGroupId, setSavingGroupId] = useState<number | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!groupsQuery.data) return;
    setDrafts((prev) => {
      const next = { ...prev };
      for (const group of groupsQuery.data) {
        if (next[group.groupId] === undefined) {
          next[group.groupId] = formatAgentMultiplier(group.sellMultiplier);
        }
      }
      return next;
    });
  }, [groupsQuery.data]);

  const settlements = useMemo(() => {
    const pages = settlementsQuery.data?.pages ?? [];
    const seen = new Set<number>();
    const list: AgentSettlement[] = [];
    for (const page of pages) {
      for (const item of page) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        list.push(item);
      }
    }
    return list;
  }, [settlementsQuery.data]);

  const refreshAll = () => {
    void groupsQuery.refetch();
    void totalsQuery.refetch();
    void settlementsQuery.refetch();
  };

  const handleSave = async (group: AgentGroupRate) => {
    if (readOnly || inFlightRef.current || savingGroupId !== null) return;
    const raw =
      drafts[group.groupId] ?? formatAgentMultiplier(group.sellMultiplier);
    const validated = validateAgentSellMultiplier(
      raw,
      group.purchaseMultiplier,
    );
    if (validated === null) {
      toast.error(
        t("luchikey.affiliate.agent.invalidRange", {
          min: formatAgentMultiplier(group.purchaseMultiplier),
          max: String(AGENT_MAX_SELL_MULTIPLIER),
        }),
      );
      return;
    }
    const target = captureProfileTarget(queryClient);
    inFlightRef.current = true;
    setSavingGroupId(group.groupId);
    try {
      const updated = await affiliateApi.agentUpdateRate(
        group.groupId,
        validated,
      );
      if (!isSameSessionTarget(queryClient, target)) return;
      queryClient.setQueryData<AgentGroupRate[]>(
        agentQueryKeys.groups,
        (current) =>
          current?.map((row) =>
            row.groupId === group.groupId
              ? { ...row, sellMultiplier: updated.sellMultiplier }
              : row,
          ),
      );
      if (mountedRef.current) {
        setDrafts((prev) => ({
          ...prev,
          [group.groupId]: formatAgentMultiplier(updated.sellMultiplier),
        }));
      }
      toast.success(t("luchikey.affiliate.agent.saved"));
      void queryClient.invalidateQueries({ queryKey: agentQueryKeys.groups });
    } catch (error) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      toast.error(
        t("luchikey.affiliate.agent.saveFailed", {
          error: relayErrorMessage(t, error),
        }),
      );
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSavingGroupId(null);
    }
  };

  const loadError =
    groupsQuery.error ?? totalsQuery.error ?? settlementsQuery.error;
  const loadingInitial =
    groupsQuery.isLoading && totalsQuery.isLoading && !groupsQuery.data;

  if (loadingInitial) {
    return (
      <div aria-hidden="true" className="flex flex-col gap-3">
        <div className="h-[92px] rounded-[20px] bg-[var(--lk-fill)] motion-safe:animate-pulse" />
        <div className="h-[140px] rounded-[20px] bg-[var(--lk-fill)] motion-safe:animate-pulse" />
      </div>
    );
  }

  return (
    <div
      data-testid="lk-agent-reseller-section"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
            {t("luchikey.affiliate.agent.description")}
          </p>
          <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.affiliate.agent.formula")}
          </p>
        </div>
        <PillButton
          size="sm"
          variant="outline"
          icon={RotateCw}
          loading={
            groupsQuery.isFetching ||
            totalsQuery.isFetching ||
            settlementsQuery.isFetching
          }
          onClick={refreshAll}
        >
          {t("luchikey.affiliate.agent.refresh")}
        </PillButton>
      </div>

      {readOnly && (
        <p
          role="status"
          className="m-0 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12px] leading-[17px] text-[var(--lk-status-warn-fg)]"
        >
          {t("luchikey.affiliate.agent.readOnlyHint")}
        </p>
      )}

      {Boolean(loadError) && (
        <FormErrorAlert>
          {t("luchikey.affiliate.agent.loadFailed", {
            error: relayErrorMessage(t, loadError),
          })}
        </FormErrorAlert>
      )}

      <div className="lk-panel grid grid-cols-3 gap-2 p-2">
        <StatTile
          icon={Coins}
          tone="blue"
          label={t("luchikey.affiliate.agent.total")}
          value={formatAgentUsd(totalsQuery.data?.commission ?? 0)}
        />
        <StatTile
          icon={Clock}
          tone="amber"
          label={t("luchikey.affiliate.agent.pending")}
          value={formatAgentUsd(totalsQuery.data?.pending ?? 0)}
        />
        <StatTile
          icon={CheckCircle2}
          tone="green"
          label={t("luchikey.affiliate.agent.settled")}
          value={formatAgentUsd(totalsQuery.data?.settled ?? 0)}
        />
      </div>

      <section className="flex flex-col gap-2">
        <h3 className="m-0 text-[13px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
          {t("luchikey.affiliate.agent.group")}
        </h3>
        {!groupsQuery.data || groupsQuery.data.length === 0 ? (
          <p className="m-0 rounded-[16px] bg-[var(--lk-fill)] px-3 py-4 text-center text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
            {t("luchikey.affiliate.agent.noGroups")}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {groupsQuery.data.map((group) => {
              const raw =
                drafts[group.groupId] ??
                formatAgentMultiplier(group.sellMultiplier);
              const parsed = validateAgentSellMultiplier(
                raw,
                group.purchaseMultiplier,
              );
              const dirty =
                parsed !== null &&
                Math.abs(parsed - group.sellMultiplier) > 1e-9;
              const invalid = parsed === null;
              const margin =
                parsed !== null
                  ? parsed - group.purchaseMultiplier
                  : group.sellMultiplier - group.purchaseMultiplier;
              const isSaving = savingGroupId === group.groupId;
              return (
                <li
                  key={group.groupId}
                  data-testid={`lk-agent-group-${group.groupId}`}
                  className="lk-row flex flex-col gap-2 px-3 py-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-[13px] font-bold leading-5 text-[var(--lk-ink-1)]">
                      {group.groupName || `#${group.groupId}`}
                    </span>
                    <div className="lk-num flex flex-wrap items-center gap-2 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                      <span>
                        {t("luchikey.affiliate.agent.purchase")}:{" "}
                        <strong className="font-bold text-[var(--lk-ink-2)]">
                          {formatAgentMultiplier(group.purchaseMultiplier)}×
                        </strong>
                      </span>
                      <span>
                        {t("luchikey.affiliate.agent.profit")}:{" "}
                        <strong
                          className={cn(
                            "font-bold",
                            margin > 0
                              ? "text-[var(--lk-status-ok-fg)]"
                              : "text-[var(--lk-ink-2)]",
                          )}
                        >
                          +{formatAgentMultiplier(Math.max(0, margin))}×
                        </strong>
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor={`lk-agent-sell-${group.groupId}`}
                      className="shrink-0 text-[12px] font-semibold text-[var(--lk-ink-2)]"
                    >
                      {t("luchikey.affiliate.agent.sell")}
                    </label>
                    <input
                      id={`lk-agent-sell-${group.groupId}`}
                      type="number"
                      step="0.01"
                      min={group.purchaseMultiplier}
                      max={AGENT_MAX_SELL_MULTIPLIER}
                      disabled={readOnly || isSaving || !group.enabled}
                      value={raw}
                      onChange={(event) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [group.groupId]: event.target.value,
                        }))
                      }
                      className={cn(
                        FIELD_CLASS,
                        "lk-num h-8 w-28 px-2.5 text-[13px]",
                      )}
                    />
                    {!readOnly && (
                      <PillButton
                        size="sm"
                        variant={dirty ? "primary" : "outline"}
                        icon={Save}
                        loading={isSaving}
                        disabled={
                          isSaving || !group.enabled || invalid || !dirty
                        }
                        onClick={() => void handleSave(group)}
                      >
                        {isSaving
                          ? t("luchikey.affiliate.agent.saving")
                          : t("luchikey.affiliate.agent.save")}
                      </PillButton>
                    )}
                  </div>
                  {invalid && !readOnly && (
                    <p
                      role="alert"
                      className="m-0 text-[11.5px] leading-4 text-[var(--lk-danger-fg)]"
                    >
                      {t("luchikey.affiliate.agent.invalidRange", {
                        min: formatAgentMultiplier(group.purchaseMultiplier),
                        max: String(AGENT_MAX_SELL_MULTIPLIER),
                      })}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="m-0 text-[13px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
          {t("luchikey.affiliate.agent.ledgerTitle")}
        </h3>
        {settlements.length === 0 ? (
          <p className="m-0 rounded-[16px] bg-[var(--lk-fill)] px-3 py-4 text-center text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
            {t("luchikey.affiliate.agent.noLedger")}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {settlements.map((item) => {
              const isRefund = item.kind === "refund";
              const isSettled = item.status === "settled";
              const statusTone = isRefund
                ? "exhausted"
                : isSettled
                  ? "ok"
                  : "warn";
              const statusLabel = isRefund
                ? t("luchikey.affiliate.agent.statusReversal")
                : isSettled
                  ? t("luchikey.affiliate.agent.statusSettled")
                  : t("luchikey.affiliate.agent.statusPending");
              const commissionPrefix = item.commissionAmount > 0 ? "+" : "";
              return (
                <li
                  key={item.id}
                  data-testid={`lk-agent-settlement-${item.id}`}
                  className="lk-row flex items-center justify-between gap-3 px-3 py-2"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[12.5px] font-bold leading-4 text-[var(--lk-ink-1)]">
                        {item.userEmail || `#${item.userId}`}
                      </span>
                      <span className="text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                        · {item.groupName || `#${item.groupId}`}
                      </span>
                    </div>
                    <div className="lk-num flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                      <span>{formatDateTime(item.createdAt, locale)}</span>
                      <span>
                        {t("luchikey.affiliate.agent.customerCharge")}{" "}
                        {formatAgentUsd(item.actualCost)}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span
                      className={cn(
                        "lk-num text-[12.5px] font-bold leading-4",
                        item.commissionAmount < 0 || isRefund
                          ? "text-[var(--lk-danger-fg)]"
                          : "text-[var(--lk-status-ok-fg)]",
                      )}
                    >
                      {commissionPrefix}
                      {formatAgentUsd(item.commissionAmount)}
                    </span>
                    <StatusPill tone={statusTone} size="sm" dot={false}>
                      {statusLabel}
                    </StatusPill>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {settlementsQuery.hasNextPage && (
          <PillButton
            size="sm"
            variant="outline"
            className="self-center"
            loading={settlementsQuery.isFetchingNextPage}
            onClick={() => void settlementsQuery.fetchNextPage()}
          >
            {t("luchikey.affiliate.agent.loadMore")}
          </PillButton>
        )}
      </section>
    </div>
  );
}
