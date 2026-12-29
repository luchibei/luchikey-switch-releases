import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { ChartColumn, LogIn, RefreshCw, RotateCw } from "lucide-react";
import {
  FormErrorAlert,
  PillButton,
  SegmentedSwitch,
  SheetHeader,
} from "@/components/luchikey/kit";
import {
  filterSpan,
  modelScope,
  nextModelChoices,
  readUsageFilters,
  saveUsageFilters,
  usageQueryFor,
  type ModelChoices,
  type UsageFilters,
} from "@/lib/luchikey/usageFilters";
import {
  DEFAULT_USAGE_SORT,
  type ErrorQuery,
  type UsageSort,
} from "@/lib/api/relayUsage";
import { formatCount } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { granularityFor, localTimezone } from "@/lib/luchikey/usageRange";
import { cn } from "@/lib/utils";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  relayQueryKeys,
  usePublicSettings,
  useRelayGroups,
  useRelayKeys,
  useRelaySignedIn,
} from "../account/queries";
import { useSubscriptions } from "../account/subscriptionQueries";
import { ErrorRequestList } from "./ErrorRequestList";
import { ExportUsageButton } from "./ExportUsageButton";
import { UsageBreakdown } from "./UsageBreakdown";
import { UsageFilterBar } from "./UsageFilterBar";
import { UsageRecords } from "./UsageRecords";
import { UsageStatTiles } from "./UsageStatTiles";
import { UsageTrafficPanel } from "./UsageTrafficPanel";
import { UsageTrend } from "./UsageTrend";
import {
  resolveUsageFilterDependencyState,
  useErrorRequestsVisible,
  useUsageErrorCount,
  useUsageLogs,
  useUsageSnapshot,
  useUsageStats,
} from "./useAccountUsage";
import {
  subscribeUsageViewRequest,
  takeUsageViewPayload,
  type UsageViewIntentPayload,
} from "./usageViewIntent";

type UsageTopTab = "logs" | "errors" | "traffic";

/** 趋势和分布并排时一栏至少多宽 */
const CHART_GRID_STYLE = {
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))",
} as const;

/**
 * 账户用量（网页控制台「使用记录」，原生）：时间段和筛选（记在本机）、合计、趋势、分布、
 * 明细和错误请求、导出 CSV。数据都来自网关，和网站上的一致。
 */
export function AccountUsagePage({ switcher }: { switcher: ReactNode }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const signedIn = useRelaySignedIn();
  const { loading, status, openLogin } = useRelayAccount();
  const currentOwner = signedIn ? (status?.user?.id ?? null) : null;
  const lastOwnerRef = useRef<number | null>(currentOwner);
  const lastSignedInRef = useRef<boolean>(signedIn);
  const [filters, setFilters] = useState<UsageFilters>(readUsageFilters);
  const [logSort, setLogSort] = useState<UsageSort>(DEFAULT_USAGE_SORT);
  const [topTab, setTopTab] = useState<UsageTopTab>("logs");
  const [activeErrorQuery, setActiveErrorQuery] = useState<ErrorQuery | null>(
    null,
  );
  const [trafficRefreshNonce, setTrafficRefreshNonce] = useState(0);
  const [exportBusy, setExportBusy] = useState(false);
  const [granularityChoice, setGranularityChoice] = useState<
    "auto" | "hour" | "day"
  >("auto");
  // 固定本次查看的时间锚点（仅在切换时间段、切换账号或点击刷新时推进），避免 `24h` RFC3339 时间戳每次重渲染变化导致循环请求
  const [rangeAnchor, setRangeAnchor] = useState<Date>(() => new Date());
  const timezone = useMemo(localTimezone, []);
  const keys = useRelayKeys();
  const groups = useRelayGroups();
  const settings = usePublicSettings();
  const subscriptions = useSubscriptions();
  const showBillingType =
    Boolean(settings.data?.subscriptionEnabled) ||
    (subscriptions.data?.length ?? 0) > 0;

  // 记着的 Key 已经删了、分组不能用了（或换了账号）：这次就不按它筛（不白查一轮），也从本机记的
  // 筛选里去掉。分组下拉框里只有能用的分组，不去掉的话下拉框是空的，数却全是 0，看不出为什么
  const keyIds = useMemo(() => keys.data?.map((key) => key.id), [keys.data]);
  const groupIds = useMemo(
    () => groups.data?.map((group) => group.id),
    [groups.data],
  );
  const staleKey =
    signedIn &&
    keyIds !== undefined &&
    filters.apiKeyId !== null &&
    !keyIds.includes(filters.apiKeyId);
  const staleGroup =
    signedIn &&
    groupIds !== undefined &&
    filters.groupId !== null &&
    !groupIds.includes(filters.groupId);
  const staleBillingType =
    signedIn &&
    settings.isSuccess &&
    subscriptions.isSuccess &&
    !showBillingType &&
    filters.billingType !== null;
  const stale = staleKey || staleGroup || staleBillingType;
  const effective = stale
    ? {
        ...filters,
        apiKeyId: staleKey ? null : filters.apiKeyId,
        groupId: staleGroup ? null : filters.groupId,
        billingType: staleBillingType ? null : filters.billingType,
      }
    : filters;
  useEffect(() => {
    if (!stale) return;
    setFilters(effective);
    saveUsageFilters(effective);
  }, [stale, effective]);
  const errorsVisible = useErrorRequestsVisible();
  const currentTab: UsageTopTab =
    topTab === "errors" && !errorsVisible ? "logs" : topTab;
  const logsTabActive = currentTab === "logs";
  // 按某把 Key、某个分组筛时，先等列表成功返回（看看还在不在）再查，避免报错期间放行陈旧筛选；错误请求不按分组筛选，跳过分组阻塞
  const filterDeps = resolveUsageFilterDependencyState(filters, keys, groups, {
    requireGroups: logsTabActive,
  });

  const now = rangeAnchor;
  const span = filterSpan(effective, now);
  const spanKey = span ? `${span.startDate}..${span.endDate}` : "";
  const prevSpanKeyRef = useRef(spanKey);
  useEffect(() => {
    if (prevSpanKeyRef.current !== spanKey) {
      prevSpanKeyRef.current = spanKey;
      setGranularityChoice("auto");
    }
  }, [spanKey]);
  const query =
    filterDeps.ready && span ? usageQueryFor(effective, now, timezone) : null;
  const granularity =
    granularityChoice === "auto"
      ? span
        ? granularityFor(span)
        : "day"
      : granularityChoice;
  const stats = useUsageStats(query, logsTabActive);
  const snapshot = useUsageSnapshot(query, granularity, logsTabActive);
  const logs = useUsageLogs(query, logSort, logsTabActive);
  const errorCountQuery = useUsageErrorCount(query, currentTab !== "traffic");
  const errorCount = errorCountQuery.data ?? 0;

  const errorTabOption =
    errorCount > 0
      ? {
          value: "errors" as const,
          label: t("luchikey.usageErrors.tabWithCount", {
            count: (errorCount > 999
              ? "999+"
              : String(errorCount)) as unknown as number,
          }),
          title: t("luchikey.usageErrors.countTitle", {
            count: errorCount,
            formatted: formatCount(errorCount, locale),
          }),
        }
      : { value: "errors" as const, label: t("luchikey.usage.records.errors") };

  const topTabOptions = [
    { value: "logs" as const, label: t("luchikey.usage.records.logs") },
    ...(errorsVisible ? [errorTabOption] : []),
    { value: "traffic" as const, label: t("luchikey.usageTraffic.tab") },
  ];

  // 模型下拉框的候选：按某个模型筛时网关只回这一个模型，沿用没按模型筛时的完整列表。
  // 只认属于这次查询的数据（换筛选时先留着的旧数据不算）
  const [modelChoices, setModelChoices] = useState<ModelChoices | null>(null);
  useEffect(() => {
    const prevSignedIn = lastSignedInRef.current;
    const prevOwner = lastOwnerRef.current;
    lastSignedInRef.current = signedIn;
    lastOwnerRef.current = currentOwner;
    const switchedAccount = prevOwner !== null && prevOwner !== currentOwner;
    const signedInAfterMount = !prevSignedIn && signedIn;
    if (!signedIn || switchedAccount) {
      setModelChoices(null);
      setActiveErrorQuery(null);
      setTopTab("logs");
      setFilters(readUsageFilters());
      setLogSort(DEFAULT_USAGE_SORT);
      setRangeAnchor(new Date());
    } else if (signedInAfterMount) {
      setRangeAnchor(new Date());
    }
  }, [signedIn, currentOwner]);
  const freshModels = snapshot.isPlaceholderData
    ? undefined
    : snapshot.data?.models;
  const scope = query ? modelScope(query) : null;
  const modelFiltered = query?.model != null;
  useEffect(() => {
    if (!freshModels || scope === null) return;
    const names = freshModels.map((model) => model.name);
    setModelChoices((previous) =>
      nextModelChoices(previous, scope, modelFiltered, names),
    );
  }, [freshModels, scope, modelFiltered]);

  const update = (next: UsageFilters) => {
    if (next.range !== filters.range) {
      setRangeAnchor(new Date());
    }
    setFilters(next);
    saveUsageFilters(next);
  };

  // 刷新：推进时间锚点，明细和错误请求回到第一页再取（不把加载过的几十页全重取一遍，限流很紧）；同时刷新筛选依赖列表与实时负载
  const refresh = () => {
    setRangeAnchor(new Date());
    setTrafficRefreshNonce((n) => n + 1);
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.keys,
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.groups,
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.dashboard,
    });
    void queryClient.resetQueries({
      queryKey: [...relayQueryKeys.accountUsage, "logs"],
    });
    void queryClient.resetQueries({
      queryKey: [...relayQueryKeys.accountUsage, "errors"],
    });
    void queryClient.invalidateQueries({
      queryKey: [...relayQueryKeys.accountUsage, "stats"],
    });
    void queryClient.invalidateQueries({
      queryKey: [...relayQueryKeys.accountUsage, "snapshot"],
    });
    void queryClient.invalidateQueries({
      queryKey: [...relayQueryKeys.accountUsage, "traffic"],
    });
    void queryClient.invalidateQueries({
      queryKey: [...relayQueryKeys.accountUsage, "traffic-keys"],
    });
  };
  useEffect(() => {
    const applyIntent = (payload: UsageViewIntentPayload | null) => {
      if (!payload) return;
      if (payload.tab) {
        setTopTab(payload.tab);
      }
      if (
        payload.groupId !== undefined ||
        payload.apiKeyId !== undefined ||
        payload.model !== undefined
      ) {
        setFilters((prev) => {
          const next: UsageFilters = {
            ...prev,
            ...(payload.groupId !== undefined && { groupId: payload.groupId }),
            ...(payload.apiKeyId !== undefined && {
              apiKeyId: payload.apiKeyId,
            }),
            ...(payload.model !== undefined && { model: payload.model }),
          };
          saveUsageFilters(next);
          return next;
        });
      }
    };
    applyIntent(takeUsageViewPayload() ?? null);
    return subscribeUsageViewRequest(() => {
      applyIntent(takeUsageViewPayload() ?? null);
    });
  }, []);

  const showExport =
    exportBusy ||
    ((currentTab === "logs" || currentTab === "errors") &&
      Boolean(span) &&
      filterDeps.errorKind === null);
  const usageFetchingCount = useIsFetching({
    queryKey: relayQueryKeys.accountUsage,
  });
  const fetching = usageFetchingCount > 0 || filterDeps.isFetching;

  return (
    <>
      <SheetHeader
        icon={ChartColumn}
        tone="purple"
        title={t("luchikey.usage.title")}
        subtitle={t("luchikey.usage.subtitle")}
        titleAddon={switcher}
        actions={
          signedIn ? (
            <PillButton
              variant="muted"
              icon={RefreshCw}
              loading={fetching}
              onClick={refresh}
            >
              {t("luchikey.usage.refresh")}
            </PillButton>
          ) : undefined
        }
        className="px-[30px] pt-6"
      />
      <div
        id="main-content"
        className="lk-page-scroll min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-5 pb-6 pe-[22px] ps-[30px] pt-[18px]">
          {!signedIn && loading ? (
            <div
              role="status"
              aria-label={t("common.loading", { defaultValue: "加载中" })}
              data-testid="lk-usage-auth-loading"
              className="flex flex-col gap-4"
            >
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[0, 1, 2, 3].map((index) => (
                  <div
                    key={index}
                    aria-hidden="true"
                    className="h-[92px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
                  />
                ))}
              </div>
              <div
                aria-hidden="true"
                className="h-[200px] rounded-[20px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
              />
            </div>
          ) : !signedIn ? (
            <div className="lk-panel flex flex-col items-center gap-3 px-6 py-10 text-center">
              <p className="m-0 text-[14px] font-semibold text-[var(--lk-ink-2)]">
                {t("luchikey.usage.signedOut")}
              </p>
              <PillButton icon={LogIn} onClick={openLogin}>
                {t("luchikey.usage.signIn")}
              </PillButton>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SegmentedSwitch<UsageTopTab>
                  ariaLabel={t("luchikey.usage.records.label")}
                  value={currentTab}
                  onChange={setTopTab}
                  options={topTabOptions}
                />
                <div
                  hidden={!showExport}
                  className={cn(!showExport && "hidden")}
                >
                  <ExportUsageButton
                    key={currentOwner ?? "guest"}
                    query={query}
                    errorQuery={activeErrorQuery}
                    mode={currentTab === "errors" ? "errors" : "logs"}
                    span={span}
                    onBusyChange={setExportBusy}
                  />
                </div>
              </div>
              {currentTab === "traffic" ? (
                <UsageTrafficPanel
                  key={currentOwner ?? "guest"}
                  refreshNonce={trafficRefreshNonce}
                />
              ) : (
                <>
                  <UsageFilterBar
                    filters={effective}
                    onChange={update}
                    now={now}
                    keys={keys.data ?? []}
                    groups={groups.data ?? []}
                    models={
                      modelChoices?.names ??
                      snapshot.data?.models.map((model) => model.name) ??
                      []
                    }
                    showBillingType={showBillingType}
                    showExtendedFilters={logsTabActive}
                  />
                  {!span ? (
                    // 自定义日期不对：上面已经说了哪里不对，这里不画旧数据
                    <p className="m-0 py-10 text-center text-[13px] text-[var(--lk-ink-3)]">
                      {t("luchikey.usage.pickRange")}
                    </p>
                  ) : filterDeps.errorKind !== null ? (
                    <div
                      role="alert"
                      data-testid="lk-usage-filter-deps-error"
                      className="lk-panel flex flex-col items-start gap-3 px-5 py-4"
                    >
                      <FormErrorAlert>
                        {t(
                          filterDeps.errorKind === "both"
                            ? "luchikey.usage.filterDeps.keysAndGroupsFailed"
                            : filterDeps.errorKind === "keys"
                              ? "luchikey.usage.filterDeps.keysFailed"
                              : "luchikey.usage.filterDeps.groupsFailed",
                          {
                            error: relayErrorMessage(t, filterDeps.error),
                          },
                        )}
                      </FormErrorAlert>
                      <div className="flex flex-wrap items-center gap-2">
                        <PillButton
                          size="sm"
                          variant="outline"
                          icon={RotateCw}
                          loading={filterDeps.isFetching}
                          onClick={filterDeps.retry}
                        >
                          {t("luchikey.usage.filterDeps.retry")}
                        </PillButton>
                        <PillButton
                          size="sm"
                          variant="muted"
                          onClick={() =>
                            update(filterDeps.clearBlockedFilters(effective))
                          }
                        >
                          {t("luchikey.usage.filterDeps.clearBlocked")}
                        </PillButton>
                      </div>
                    </div>
                  ) : currentTab === "errors" ? (
                    <ErrorRequestList
                      key={currentOwner ?? "guest"}
                      base={query}
                      modelSuggestions={
                        modelChoices?.names ??
                        snapshot.data?.models.map((model) => model.name) ??
                        []
                      }
                      onErrorQueryChange={setActiveErrorQuery}
                    />
                  ) : (
                    <>
                      <UsageStatTiles query={stats} />
                      <div className="grid gap-4" style={CHART_GRID_STYLE}>
                        <UsageTrend
                          query={snapshot}
                          granularity={granularity}
                          onGranularityChange={setGranularityChoice}
                          span={span}
                        />
                        <UsageBreakdown
                          snapshot={snapshot}
                          stats={stats}
                          filterKey={`${spanKey}:${effective.apiKeyId ?? ""}:${effective.groupId ?? ""}:${effective.model ?? ""}:${effective.requestType ?? ""}:${effective.billingMode ?? ""}:${effective.billingType ?? ""}:${effective.nativeCompaction ? "1" : "0"}`}
                          onSelectModel={(model) =>
                            update({ ...effective, model })
                          }
                          onSelectGroup={(groupId) =>
                            update({ ...effective, groupId })
                          }
                        />
                      </div>
                      <UsageRecords
                        key={currentOwner ?? "guest"}
                        logs={logs}
                        sort={logSort}
                        onSortChange={setLogSort}
                      />
                    </>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
