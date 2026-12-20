import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronLeft,
  ChevronRight,
  HardDrive,
  RotateCw,
} from "lucide-react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChipGroup,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FormErrorAlert,
  PillButton,
  StatTile,
} from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import { isRelayError } from "@/lib/api/relayAccount";
import type {
  TrafficKey,
  TrafficPeriod,
  TrafficReport,
} from "@/lib/api/relayTraffic";
import { formatCount } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  formatBytes,
  rangeLabel,
  shiftPeriodDate,
  siteDate,
} from "@/lib/luchikey/trafficFormat";
import { localDay } from "@/lib/luchikey/usageRange";
import { cn } from "@/lib/utils";
import { SearchableSelect } from "./SearchableSelect";
import { usePrefersReducedMotion } from "./usePrefersReducedMotion";
import {
  useTrafficDetails,
  useTrafficKeys,
  useTrafficSummary,
} from "./useUsageTraffic";

const PERIODS: readonly TrafficPeriod[] = ["day", "week", "month", "year"];
const AXIS_TICK = { fill: "var(--lk-ink-3)", fontSize: 11 } as const;
const formatByteTick = (v: number) => formatBytes(v);

function isInvalidCursorError(err: unknown): boolean {
  if (!isRelayError(err)) return false;
  return (
    err.kind === "invalidRequest" &&
    err.message.toLowerCase().includes("invalid cursor")
  );
}

function formatSiteTimestamp(iso: string, timeZone: string, locale: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone: timeZone || "UTC",
      dateStyle: "short",
      timeStyle: "medium",
    }).format(date);
  } catch {
    return date.toLocaleString(locale);
  }
}

/**
 * 「流量」分段：按站点时区自然周期统计 HTTP/SSE 上传与下载字节数。
 * 不受页面顶部时间段/模型/Key 筛选影响。
 */
export function UsageTrafficPanel({
  refreshNonce = 0,
}: {
  refreshNonce?: number;
} = {}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const reducedMotion = usePrefersReducedMotion();
  const now = useMemo(() => new Date(), [refreshNonce]);

  const [period, setPeriod] = useState<TrafficPeriod>("month");
  const [date, setDate] = useState("");
  const [apiKeyId, setApiKeyId] = useState<number | null>(null);
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([null]);
  const [pinnedDate, setPinnedDate] = useState<string | null>(null);
  const [keySearch, setKeySearch] = useState("");
  const [knownKeysById, setKnownKeysById] = useState<
    ReadonlyMap<number, TrafficKey>
  >(() => new Map());
  const [cachedDetails, setCachedDetails] = useState<{
    scope: string;
    data: TrafficReport;
  } | null>(null);
  const invalidCursorResetRef = useRef(false);
  const prevRefreshNonceRef = useRef(refreshNonce);

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null;
  const effectiveDate = pinnedDate ?? date;
  const detailsScope = `${period}:${effectiveDate}:${apiKeyId ?? ""}`;
  const trimmedKeySearch = keySearch.trim();

  const summary = useTrafficSummary({
    period,
    date: effectiveDate,
    apiKeyId,
  });
  const details = useTrafficDetails({
    period,
    date: effectiveDate,
    apiKeyId,
    cursor: currentCursor,
  });
  const baseTrafficKeys = useTrafficKeys("");
  const searchedTrafficKeys = useTrafficKeys(
    trimmedKeySearch,
    trimmedKeySearch.length > 0,
  );
  const activeTrafficKeys = trimmedKeySearch
    ? searchedTrafficKeys
    : baseTrafficKeys;

  // 页面顶部点「刷新」时重置分页游标、跨零点钉住日期与游标重查标记
  useEffect(() => {
    if (prevRefreshNonceRef.current === refreshNonce) return;
    prevRefreshNonceRef.current = refreshNonce;
    invalidCursorResetRef.current = false;
    setCursorStack([null]);
    setPinnedDate(null);
  }, [refreshNonce]);

  // 累积已知的 Key 名称，避免远程搜索时清空表格中其他 Key 名称或选中后 300ms 回退为 #ID
  useEffect(() => {
    const incoming = [
      ...(baseTrafficKeys.data ?? []),
      ...(searchedTrafficKeys.data ?? []),
    ];
    if (incoming.length === 0) return;
    setKnownKeysById((prev) => {
      let next: Map<number, TrafficKey> | null = null;
      for (const k of incoming) {
        const existing = prev.get(k.id);
        if (
          !existing ||
          existing.name !== k.name ||
          existing.deleted !== k.deleted
        ) {
          if (!next) next = new Map(prev);
          next.set(k.id, k);
        }
      }
      return next ?? prev;
    });
  }, [baseTrafficKeys.data, searchedTrafficKeys.data]);

  // 同一筛选条件下保留最近一次成功的明细页，避免翻页报错时表格与分页器整体塌缩
  useEffect(() => {
    if (!details.data || details.isPlaceholderData) return;
    setCachedDetails({ scope: detailsScope, data: details.data });
  }, [details.data, details.isPlaceholderData, detailsScope]);

  // 跨零点对齐：details 第一页返回后若与 summary 起点不同，钉住同一天重查 summary
  useEffect(() => {
    if (currentCursor !== null || !details.data || details.isPlaceholderData) {
      return;
    }
    const detailsStart = siteDate(details.data.start, details.data.timezone);
    if (
      summary.data &&
      !summary.isPlaceholderData &&
      siteDate(summary.data.start, summary.data.timezone) !== detailsStart
    ) {
      setPinnedDate(detailsStart);
    }
  }, [
    currentCursor,
    details.data,
    details.isPlaceholderData,
    summary.data,
    summary.isPlaceholderData,
  ]);

  // 游标失效（400 Invalid cursor）自动回第 1 页重查一次
  useEffect(() => {
    if (
      details.isError &&
      currentCursor !== null &&
      isInvalidCursorError(details.error) &&
      !invalidCursorResetRef.current
    ) {
      invalidCursorResetRef.current = true;
      setCursorStack([null]);
    }
  }, [details.isError, details.error, currentCursor]);

  const resetPaging = () => {
    invalidCursorResetRef.current = false;
    setCursorStack([null]);
    setPinnedDate(null);
  };

  const handlePeriodChange = (next: TrafficPeriod) => {
    setPeriod(next);
    resetPaging();
  };

  const displayDetails =
    details.data ??
    (cachedDetails?.scope === detailsScope ? cachedDetails.data : undefined);
  const activeReport = summary.data ?? displayDetails;
  const serverToday = activeReport?.timezone
    ? siteDate(now.toISOString(), activeReport.timezone)
    : localDay(now);

  const handleDateChange = (next: string) => {
    const clamped = next && next > serverToday ? serverToday : next;
    setDate(clamped);
    resetPaging();
  };

  const handleKeyChange = (next: number | null) => {
    setApiKeyId(next);
    resetPaging();
  };

  const nextPeriodDate = activeReport
    ? shiftPeriodDate(
        activeReport.start,
        activeReport.timezone,
        period,
        1,
      )
    : null;
  const canStepNext =
    Boolean(activeReport) &&
    nextPeriodDate !== null &&
    nextPeriodDate <= serverToday;

  const shiftPeriod = (dir: -1 | 1) => {
    if (!activeReport) return;
    if (dir === 1 && !canStepNext) return;
    const nextDate = shiftPeriodDate(
      activeReport.start,
      activeReport.timezone,
      period,
      dir,
    );
    handleDateChange(nextDate);
  };

  const keyNameById = useMemo(() => {
    const map = new Map<number, string>();
    const add = (k: TrafficKey) => {
      map.set(
        k.id,
        k.deleted
          ? t("luchikey.usageTraffic.deletedKey", { name: k.name })
          : k.name,
      );
    };
    for (const k of knownKeysById.values()) add(k);
    for (const k of baseTrafficKeys.data ?? []) add(k);
    for (const k of searchedTrafficKeys.data ?? []) add(k);
    return map;
  }, [knownKeysById, baseTrafficKeys.data, searchedTrafficKeys.data, t]);

  const keyOptions = useMemo(
    () =>
      (activeTrafficKeys.data ?? []).map((k) => ({
        value: String(k.id),
        label: k.deleted
          ? t("luchikey.usageTraffic.deletedKey", { name: k.name })
          : k.name,
      })),
    [activeTrafficKeys.data, t],
  );

  const tz = activeReport?.timezone ?? "UTC";
  const trendScopeText =
    period === "day"
      ? t("luchikey.usageTraffic.trendScopes.hour")
      : period === "year"
        ? t("luchikey.usageTraffic.trendScopes.month")
        : t("luchikey.usageTraffic.trendScopes.day");

  const pageNumber = cursorStack.length;
  const items = displayDetails?.items ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-[14px] bg-[var(--lk-status-info-bg)] px-3.5 py-2.5 text-[12.5px] leading-5 text-[var(--lk-status-info-fg)]">
        {t("luchikey.usageTraffic.scope")}
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <span className={FIELD_LABEL_CLASS}>
                {t("luchikey.usageTraffic.period")}
              </span>
              <ChipGroup<TrafficPeriod>
                ariaLabel={t("luchikey.usageTraffic.period")}
                size="md"
                value={period}
                onChange={handlePeriodChange}
                options={PERIODS.map((p) => ({
                  value: p,
                  label: t(`luchikey.usageTraffic.periods.${p}`),
                }))}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="lk-traffic-date" className={FIELD_LABEL_CLASS}>
                {t("luchikey.usageTraffic.date")}
              </label>
              <Input
                id="lk-traffic-date"
                type="date"
                value={date}
                max={serverToday}
                onChange={(e) => handleDateChange(e.target.value)}
                className={cn(FIELD_CLASS, "w-[160px]")}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <span className={FIELD_LABEL_CLASS}>
                {t("luchikey.usageTraffic.key")}
              </span>
              <SearchableSelect
                value={apiKeyId === null ? null : String(apiKeyId)}
                selectedLabel={
                  apiKeyId !== null ? (keyNameById.get(apiKeyId) ?? null) : null
                }
                onChange={(v) =>
                  handleKeyChange(v === null ? null : Number(v))
                }
                options={keyOptions}
                allLabel={t("luchikey.usageTraffic.allKeys")}
                searchPlaceholder={t("luchikey.usage.filter.searchKey")}
                emptyLabel={t("luchikey.usage.filter.noMatch")}
                ariaLabel={t("luchikey.usageTraffic.key")}
                className="w-[210px]"
                remote
                onSearch={setKeySearch}
                loading={activeTrafficKeys.isFetching}
                errorText={
                  activeTrafficKeys.isError
                    ? t("luchikey.usageTraffic.keysFailed")
                    : null
                }
                onRetry={() => void activeTrafficKeys.refetch()}
                retryLabel={t("luchikey.home.retry")}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <PillButton
                variant="outline"
                size="sm"
                icon={ChevronLeft}
                disabled={!activeReport}
                onClick={() => shiftPeriod(-1)}
              >
                {t("luchikey.usageTraffic.previousPeriod")}
              </PillButton>
              <PillButton
                variant="outline"
                size="sm"
                trailingIcon={ChevronRight}
                disabled={!canStepNext}
                onClick={() => shiftPeriod(1)}
              >
                {t("luchikey.usageTraffic.nextPeriod")}
              </PillButton>
            </div>
          </div>
          {activeReport && (
            <span className="text-[11.5px] text-[var(--lk-ink-3)]">
              {t("luchikey.usageTraffic.range", {
                range: rangeLabel(activeReport),
                timezone: tz,
              })}
            </span>
          )}
        </div>
        <p className="m-0 text-[11.5px] text-[var(--lk-ink-3)]">
          {t("luchikey.usageTraffic.keyHint")}
        </p>
      </div>

      {summary.isError && (
        <div className="flex flex-wrap items-center gap-3">
          <FormErrorAlert>
            {t("luchikey.usageTraffic.failed", {
              error: relayErrorMessage(t, summary.error),
            })}
          </FormErrorAlert>
          <PillButton
            variant="outline"
            size="sm"
            icon={RotateCw}
            loading={summary.isFetching}
            onClick={() => void summary.refetch()}
          >
            {t("luchikey.home.retry")}
          </PillButton>
        </div>
      )}
      {!summary.data ? (
        summary.isError ? null : (
          <div className="flex flex-col gap-2">
            <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.usageTraffic.loading")}
            </p>
            <div
              aria-hidden="true"
              className="grid gap-3"
              style={{
                gridTemplateColumns:
                  "repeat(auto-fit, minmax(min(100%, 150px), 1fr))",
              }}
            >
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-[88px] rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
                />
              ))}
            </div>
          </div>
        )
      ) : (
        <>
          <div
            className="grid gap-3"
            style={{
              gridTemplateColumns:
                "repeat(auto-fit, minmax(min(100%, 150px), 1fr))",
            }}
          >
            <StatTile
              icon={ArrowUpFromLine}
              tone="blue"
              label={t("luchikey.usageTraffic.upload")}
              value={formatBytes(summary.data.uploadBytes)}
              hint={t("luchikey.usageTraffic.rawBytes", {
                bytes: formatCount(summary.data.uploadBytes, locale),
              })}
            />
            <StatTile
              icon={ArrowDownToLine}
              tone="green"
              label={t("luchikey.usageTraffic.download")}
              value={formatBytes(summary.data.downloadBytes)}
              hint={t("luchikey.usageTraffic.rawBytes", {
                bytes: formatCount(summary.data.downloadBytes, locale),
              })}
            />
            <StatTile
              icon={HardDrive}
              tone="purple"
              label={t("luchikey.usageTraffic.total")}
              value={formatBytes(summary.data.totalBytes)}
              hint={t("luchikey.usageTraffic.rawBytes", {
                bytes: formatCount(summary.data.totalBytes, locale),
              })}
            />
            <StatTile
              icon={Activity}
              tone="amber"
              label={t("luchikey.usageTraffic.requests")}
              value={formatCount(summary.data.requests, locale)}
            />
          </div>

          <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {summary.data.recordedSince
              ? t("luchikey.usageTraffic.since", {
                  time: formatSiteTimestamp(
                    summary.data.recordedSince,
                    tz,
                    locale,
                  ),
                })
              : t("luchikey.usageTraffic.notRecorded")}{" "}
            {t("luchikey.usageTraffic.history")}
          </p>

          {summary.data.requests > 0 && summary.data.trend.length > 0 ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="m-0 text-[13px] font-extrabold text-[var(--lk-ink-1)]">
                  {t("luchikey.usageTraffic.trend")}
                </h3>
                <span className="text-[11.5px] text-[var(--lk-ink-3)]">
                  {trendScopeText}
                </span>
              </div>
              <div className="h-[180px] w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={summary.data.trend}>
                    <CartesianGrid
                      vertical={false}
                      stroke="var(--lk-chart-grid)"
                      strokeDasharray="3 3"
                    />
                    <XAxis
                      dataKey="bucket"
                      minTickGap={24}
                      tick={AXIS_TICK}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      width={58}
                      tick={AXIS_TICK}
                      axisLine={false}
                      tickLine={false}
                      tickFormatter={formatByteTick}
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload?.length) return null;
                        const row = payload[0]?.payload as
                          | (typeof summary.data.trend)[number]
                          | undefined;
                        if (!row) return null;
                        return (
                          <div className="lk-num flex flex-col gap-0.5 rounded-xl border border-[var(--lk-line)] bg-[var(--lk-panel)] px-3 py-2 text-[12px] text-[var(--lk-ink-1)] shadow-v7-lg">
                            <div className="font-bold">{row.bucket}</div>
                            <div>
                              {t("luchikey.usageTraffic.upload")}:{" "}
                              {formatBytes(row.uploadBytes)}
                            </div>
                            <div>
                              {t("luchikey.usageTraffic.download")}:{" "}
                              {formatBytes(row.downloadBytes)}
                            </div>
                            <div>
                              {t("luchikey.usageTraffic.total")}:{" "}
                              {formatBytes(row.totalBytes)}
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Bar
                      dataKey="uploadBytes"
                      stackId="traffic"
                      fill="var(--lk-status-info-dot)"
                      isAnimationActive={!reducedMotion}
                    />
                    <Bar
                      dataKey="downloadBytes"
                      stackId="traffic"
                      fill="var(--lk-status-ok-dot)"
                      isAnimationActive={!reducedMotion}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <details className="text-[12px]">
                <summary className="cursor-pointer font-semibold text-[var(--lk-ink-2)]">
                  {t("luchikey.usageTraffic.trendDetails")}
                </summary>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full border-collapse text-[12px]">
                    <thead>
                      <tr className="border-b border-[var(--lk-chart-grid)] text-[var(--lk-ink-3)]">
                        <th className="px-2 py-1 text-start">
                          {t("luchikey.usageTraffic.bucket")}
                        </th>
                        <th className="px-2 py-1 text-end">
                          {t("luchikey.usageTraffic.upload")}
                        </th>
                        <th className="px-2 py-1 text-end">
                          {t("luchikey.usageTraffic.download")}
                        </th>
                        <th className="px-2 py-1 text-end">
                          {t("luchikey.usageTraffic.total")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.data.trend.map((pt) => (
                        <tr
                          key={pt.bucket}
                          className="border-b border-[var(--lk-chart-grid)]"
                        >
                          <td className="px-2 py-1">{pt.bucket}</td>
                          <td className="lk-num px-2 py-1 text-end">
                            {formatBytes(pt.uploadBytes)}
                          </td>
                          <td className="lk-num px-2 py-1 text-end">
                            {formatBytes(pt.downloadBytes)}
                          </td>
                          <td className="lk-num px-2 py-1 text-end">
                            {formatBytes(pt.totalBytes)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </div>
          ) : (
            summary.data.requests === 0 && (
              <p className="m-0 py-4 text-center text-[12.5px] text-[var(--lk-ink-3)]">
                {t("luchikey.usageTraffic.empty")}
              </p>
            )
          )}
        </>
      )}

      <div className="flex flex-col gap-2">
        <h3 className="m-0 text-[13px] font-extrabold text-[var(--lk-ink-1)]">
          {t("luchikey.usageTraffic.records")}
        </h3>
        {details.isError && (
          <div className="flex flex-wrap items-center gap-3">
            <FormErrorAlert>
              {t("luchikey.usageTraffic.recordsFailed", {
                error: relayErrorMessage(t, details.error),
              })}
            </FormErrorAlert>
            <PillButton
              variant="outline"
              size="sm"
              icon={RotateCw}
              loading={details.isFetching}
              onClick={() => void details.refetch()}
            >
              {t("luchikey.home.retry")}
            </PillButton>
          </div>
        )}
        {!displayDetails ? (
          details.isError ? null : (
            <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.usageTraffic.loadingRecords")}
            </p>
          )
        ) : items.length === 0 ? (
          details.isError ? null : (
            <p className="m-0 py-4 text-center text-[12.5px] text-[var(--lk-ink-3)]">
              {t("luchikey.usageTraffic.empty")}
            </p>
          )
        ) : (
          <div
            aria-busy={details.isFetching || undefined}
            className={cn(
              "overflow-x-auto transition-opacity",
              (details.isPlaceholderData || details.isError) && "opacity-60",
            )}
          >
            <table className="w-full min-w-[640px] border-collapse text-start text-[12px]">
              <thead>
                <tr className="border-b border-[var(--lk-chart-grid)] text-[var(--lk-ink-3)]">
                  <th className="px-2 py-1.5 text-start">
                    {t("luchikey.usageTraffic.time")}
                  </th>
                  <th className="px-2 py-1.5 text-start">
                    {t("luchikey.usageTraffic.apiKey")}
                  </th>
                  <th className="px-2 py-1.5 text-start">
                    {t("luchikey.usageTraffic.endpoint")}
                  </th>
                  <th className="px-2 py-1.5 text-end">
                    {t("luchikey.usageTraffic.upload")}
                  </th>
                  <th className="px-2 py-1.5 text-end">
                    {t("luchikey.usageTraffic.download")}
                  </th>
                  <th className="px-2 py-1.5 text-start">
                    {t("luchikey.usageTraffic.result")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const outcomeText = t(
                    `luchikey.usageTraffic.outcomes.${item.outcome}`,
                    { defaultValue: item.outcome },
                  );
                  const completed = item.outcome === "completed";
                  return (
                    <tr
                      key={item.eventId}
                      className="border-b border-[var(--lk-chart-grid)] hover:bg-[var(--lk-fill)]"
                    >
                      <td className="lk-num whitespace-nowrap px-2 py-1.5 text-[var(--lk-ink-2)]">
                        {formatSiteTimestamp(item.startedAt, tz, locale)}
                      </td>
                      <td className="max-w-[140px] truncate px-2 py-1.5 text-[var(--lk-ink-2)]">
                        {keyNameById.get(item.apiKeyId) ?? `#${item.apiKeyId}`}
                      </td>
                      <td
                        title={item.eventId}
                        className="max-w-[220px] px-2 py-1.5"
                      >
                        <div className="truncate font-mono text-[11.5px] text-[var(--lk-ink-1)]">
                          {`${item.method} ${item.endpoint}`}
                        </div>
                        <div className="truncate font-mono text-[11px] text-[var(--lk-ink-3)]">
                          {item.requestId || item.eventId}
                        </div>
                      </td>
                      <td className="lk-num px-2 py-1.5 text-end">
                        <div
                          title={t("luchikey.usageTraffic.rawBytes", {
                            bytes: item.uploadBytes,
                          })}
                        >
                          {formatBytes(item.uploadBytes)}
                        </div>
                        {!item.requestComplete && (
                          <div className="text-[11px] text-[var(--lk-status-warn-fg)]">
                            {t("luchikey.usageTraffic.partialRead")}
                          </div>
                        )}
                      </td>
                      <td
                        title={t("luchikey.usageTraffic.rawBytes", {
                          bytes: item.downloadBytes,
                        })}
                        className="lk-num px-2 py-1.5 text-end"
                      >
                        {formatBytes(item.downloadBytes)}
                      </td>
                      <td className="px-2 py-1.5">
                        <div className="lk-num text-[var(--lk-ink-1)]">
                          {t("luchikey.usageTraffic.httpStatus", {
                            code: item.statusCode,
                          })}
                        </div>
                        <div
                          className={cn(
                            "text-[11px]",
                            completed
                              ? "text-[var(--lk-status-ok-fg)]"
                              : "text-[var(--lk-status-warn-fg)]",
                          )}
                        >
                          {outcomeText}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {(items.length > 0 || pageNumber > 1) && (
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.usageTraffic.page", { page: pageNumber })}
            </span>
            <div className="flex items-center gap-2">
              <PillButton
                variant="outline"
                size="sm"
                disabled={pageNumber <= 1}
                onClick={() =>
                  setCursorStack((prev) =>
                    prev.length > 1 ? prev.slice(0, -1) : prev,
                  )
                }
              >
                {t("luchikey.usageTraffic.previous")}
              </PillButton>
              <PillButton
                variant="outline"
                size="sm"
                loading={details.isFetching && details.isPlaceholderData}
                disabled={
                  details.isFetching ||
                  details.isPlaceholderData ||
                  details.isError ||
                  !displayDetails?.hasMore ||
                  !displayDetails?.nextCursor
                }
                onClick={() => {
                  const next = displayDetails?.nextCursor;
                  if (!next) return;
                  setCursorStack((prev) => [...prev, next]);
                }}
              >
                {t("luchikey.usageTraffic.next")}
              </PillButton>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
