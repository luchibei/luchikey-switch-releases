import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AlertTriangle, Loader2, LogIn, RefreshCw } from "lucide-react";
import { usageApi } from "@/lib/api";
import { isRelayError, relayAccountApi } from "@/lib/api/relayAccount";
import { trayPanelApi } from "./api";
import { formatUsd } from "@/lib/luchikey/format";
import { primarySubscriptionMeter } from "@/lib/luchikey/subscription";
import { extractErrorMessage } from "@/utils/errorUtils";
import { useMoneyFormat } from "@/hooks/useMoneyFormat";
import { useSettingsQuery } from "@/lib/query/settings";
import { resolveUsageRange, getUsageRangePresetLabel } from "@/lib/usageRange";
import {
  fmtInt,
  formatHitRatePercent,
  formatTokensCompact,
  getLocaleFromLanguage,
  resolveTrendChartType,
} from "@/components/usage/format";
import {
  buildUsageTrendChartData,
  createUsageTrendTokenTickFormatter,
  formatUsageTrendTokenTickLabel,
  type UsageTrendChartPoint,
} from "@/components/usage/UsageTrendChart";
import type { DailyStats, UsageSummary } from "@/types/usage";
import { cn } from "@/lib/utils";

const RANGES = ["today", "7d", "30d", "all"] as const;
type Range = (typeof RANGES)[number];
const METRICS = ["tokens", "requests", "cost"] as const;
type Metric = (typeof METRICS)[number];

const RANGE_KEY = "cc-switch-tray-usage-range";
const METRIC_KEY = "cc-switch-tray-usage-metric";
/** 柱子最多这么多根，再多就把相邻的几天并成一根 */
const MAX_BARS = 31;
const DAY_SECONDS = 24 * 60 * 60;
const RELAY_REFRESH_THROTTLE_MS = 15_000;

type UsageRelayErrorKind = "sessionExpired" | "credentialStoreBusy" | "generic";

function classifyUsageRelayError(error: unknown): UsageRelayErrorKind {
  if (isRelayError(error)) {
    if (error.kind === "sessionExpired" || error.status === 401) {
      return "sessionExpired";
    }
    if (error.reason === "credential_store_transient") {
      return "credentialStoreBusy";
    }
  }
  return "generic";
}

function remembered<T extends string>(
  key: string,
  options: readonly T[],
  fallback: T,
): T {
  try {
    const value = window.localStorage.getItem(key);
    if (value && (options as readonly string[]).includes(value)) {
      return value as T;
    }
  } catch {
    // 读不到用默认值
  }
  return fallback;
}

function remember(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 记不住也不影响使用
  }
}

interface UsageData {
  summary: UsageSummary | null;
  trends: DailyStats[];
  startDate: number;
  endDate: number;
}

/** 「全部」从最早有记录的那天算起（按 0 起算后端会按天铺满几十年）。 */
async function loadUsage(range: Range): Promise<UsageData> {
  const resolved = resolveUsageRange({ preset: range });
  let { startDate } = resolved;
  const { endDate } = resolved;
  if (range === "all") {
    const first = await usageApi.getUsageFirstDate();
    if (!first) return { summary: null, trends: [], startDate, endDate };
    const [y, m, d] = first.split("-").map(Number);
    startDate = Math.floor(new Date(y, m - 1, d).getTime() / 1000);
    // 不到一天时后端会按小时分桶，至少给满一天按天显示
    startDate = Math.min(startDate, endDate - DAY_SECONDS - 1);
  }
  const [summary, trends] = await Promise.all([
    usageApi.getUsageSummary(startDate, endDate),
    usageApi.getUsageTrends(startDate, endDate),
  ]);
  return { summary, trends, startDate, endDate };
}

/** 相邻几根并成一根，标签用第一根的。 */
function bucketize(
  points: UsageTrendChartPoint[],
  maxBars: number,
): UsageTrendChartPoint[] {
  if (points.length <= maxBars) return points;
  const size = Math.ceil(points.length / maxBars);
  const merged: UsageTrendChartPoint[] = [];
  for (let i = 0; i < points.length; i += size) {
    const chunk = points.slice(i, i + size);
    const first = chunk[0];
    const last = chunk[chunk.length - 1];
    merged.push({
      ...first,
      tooltipLabel: `${first.label} – ${last.label}`,
      inputTokens: chunk.reduce((sum, p) => sum + p.inputTokens, 0),
      outputTokens: chunk.reduce((sum, p) => sum + p.outputTokens, 0),
      cacheCreationTokens: chunk.reduce(
        (sum, p) => sum + p.cacheCreationTokens,
        0,
      ),
      cacheReadTokens: chunk.reduce((sum, p) => sum + p.cacheReadTokens, 0),
      requests: chunk.reduce((sum, p) => sum + p.requests, 0),
      tokens: chunk.reduce((sum, p) => sum + p.tokens, 0),
      cost: chunk.some((p) => p.cost != null)
        ? chunk.reduce((sum, p) => sum + (p.cost ?? 0), 0)
        : null,
    });
  }
  return merged;
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "md",
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
  size?: "sm" | "md";
}) {
  const activeIdx = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  return (
    <div
      role="group"
      aria-label={label}
      data-tray-segmented=""
      onKeyDown={(event) => {
        if (options.length <= 1) return;
        let nextIdx: number | null = null;
        if (event.key === "Home") {
          nextIdx = 0;
        } else if (event.key === "End") {
          nextIdx = options.length - 1;
        } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          const idx = options.findIndex((o) => o.value === value);
          const delta = event.key === "ArrowRight" ? 1 : -1;
          nextIdx =
            (Math.max(0, idx) + delta + options.length) % options.length;
        }
        if (nextIdx === null) return;
        event.preventDefault();
        const nextOption = options[nextIdx];
        if (!nextOption) return;
        onChange(nextOption.value);
        const buttons =
          event.currentTarget.querySelectorAll<HTMLElement>("button");
        buttons[nextIdx]?.focus();
      }}
      className="relative grid rounded-lg bg-black/[0.06] p-0.5 dark:bg-white/[0.08]"
      style={{
        gridTemplateColumns: `repeat(${Math.max(1, options.length)}, minmax(0, 1fr))`,
      }}
    >
      {options.length > 0 && (
        <span
          aria-hidden="true"
          className="tp-seg-thumb pointer-events-none absolute bottom-0.5 left-0.5 top-0.5 rounded-md bg-white shadow-sm ring-1 ring-black/[0.08] motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out dark:bg-white/[0.16] dark:ring-white/[0.14]"
          style={{
            width: `calc((100% - 4px) / ${options.length})`,
            transform: `translate3d(${activeIdx * 100}%, 0, 0)`,
          }}
        />
      )}
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={cn(
            "relative z-[1] whitespace-nowrap rounded-md font-medium motion-safe:transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-2 py-1 text-xs",
            option.value === value
              ? "text-foreground"
              : "text-foreground/75 hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function Stat({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  /** 数值下面的一行小字（细分） */
  detail?: string;
}) {
  return (
    <div className="min-w-0 rounded-lg bg-black/[0.04] px-2.5 py-1.5 dark:bg-white/[0.06]">
      <div className="truncate text-[11px] text-muted-foreground">{label}</div>
      <div className="truncate text-[17px] font-semibold leading-6 tabular-nums">
        {value}
      </div>
      {detail && (
        <div className="truncate text-[10.5px] tabular-nums text-muted-foreground">
          {detail}
        </div>
      )}
    </div>
  );
}

export function UsageTab({
  refreshKey,
  visible,
  luchikeySignedIn = false,
  luchikeyAccountLabel = null,
  luchikeyUserId = null,
  luchikeyOrigin = null,
  relayStatusReady = true,
  relayStatusError = null,
  relaySessionExpired = false,
  onRelaySessionExpired,
  onRetryRelayStatus,
  onAction,
}: {
  /** 每次弹出变一次：重新取数据 */
  refreshKey: number;
  visible: boolean;
  /** 当前是否已登录 LuchiKey 账号：已登录时在顶部展示「中转站今日汇总」以区分本机代理统计 */
  luchikeySignedIn?: boolean;
  /** 当前登录的 LuchiKey 账号标识，隔离不同账号的托盘缓存键 */
  luchikeyAccountLabel?: string | null;
  /** 当前登录用户 ID，避免换号时缓存碰撞 */
  luchikeyUserId?: number | null;
  /** 当前有效镜像域，避免切换镜像后缓存碰撞 */
  luchikeyOrigin?: string | null;
  /** 等待 relayStatusQuery 就绪后再发起中转站查询，避免冷开 key 跳变双发 */
  relayStatusReady?: boolean;
  /** relayStatusQuery 失败时的错误（如 credential_store_transient / 401） */
  relayStatusError?: unknown;
  /** 本次弹出内是否已触发 401 软过期，阻止重复发出第二条鉴权请求 */
  relaySessionExpired?: boolean;
  onRelaySessionExpired?: () => void;
  onRetryRelayStatus?: () => void;
  onAction?: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { money, moneyTick, rate } = useMoneyFormat();
  // 柱形图 / 曲线面积图跟主窗口用量「设置」里选的一样
  const { data: settings } = useSettingsQuery();
  const chartType = resolveTrendChartType(settings?.usageDisplay);
  const Chart = chartType === "bar" ? BarChart : AreaChart;
  const [range, setRange] = useState<Range>(() =>
    remembered(RANGE_KEY, RANGES, "today"),
  );
  const [metric, setMetric] = useState<Metric>(() =>
    remembered(METRIC_KEY, METRICS, "tokens"),
  );
  const locale = getLocaleFromLanguage(
    i18n.resolvedLanguage || i18n.language || "en",
  );

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["tray-panel-usage", range],
    queryFn: () => loadUsage(range),
    enabled: visible,
    refetchInterval: visible ? 60_000 : false,
    placeholderData: (previous) => previous,
  });

  const relayCacheIdentity =
    luchikeyUserId !== null
      ? `u:${luchikeyUserId}`
      : (luchikeyAccountLabel ?? "");
  const relayCacheOrigin = luchikeyOrigin ?? "";

  const [localSessionExpired, setLocalSessionExpired] = useState(false);
  const lastRelayIdentityKeyRef = useRef(
    `${relayCacheIdentity}|${relayCacheOrigin}`,
  );
  useEffect(() => {
    const nextKey = `${relayCacheIdentity}|${relayCacheOrigin}`;
    if (lastRelayIdentityKeyRef.current === nextKey) return;
    lastRelayIdentityKeyRef.current = nextKey;
    setLocalSessionExpired(false);
  }, [relayCacheIdentity, relayCacheOrigin]);
  const effectiveSessionExpired = relaySessionExpired || localSessionExpired;
  const relayQueriesEnabled =
    visible && luchikeySignedIn && relayStatusReady && !effectiveSessionExpired;

  const relayDashboard = useQuery({
    queryKey: [
      "tray-panel-relay-dashboard",
      relayCacheIdentity,
      relayCacheOrigin,
    ],
    queryFn: () => relayAccountApi.dashboard(),
    enabled: relayQueriesEnabled,
    staleTime: 60_000,
    retry: false,
  });

  const relaySubscriptions = useQuery({
    queryKey: [
      "tray-panel-relay-subscriptions",
      relayCacheIdentity,
      relayCacheOrigin,
    ],
    queryFn: () => trayPanelApi.relaySubscriptionsSummary(),
    enabled: relayQueriesEnabled,
    staleTime: 60_000,
    retry: false,
  });

  const activeRelayError =
    relayStatusError ??
    (relayDashboard.isError ? relayDashboard.error : null) ??
    (relaySubscriptions.isError ? relaySubscriptions.error : null);
  const relayErrorKind: UsageRelayErrorKind | null = effectiveSessionExpired
    ? "sessionExpired"
    : activeRelayError
      ? classifyUsageRelayError(activeRelayError)
      : null;

  useEffect(() => {
    if (
      activeRelayError &&
      classifyUsageRelayError(activeRelayError) === "sessionExpired"
    ) {
      setLocalSessionExpired(true);
      onRelaySessionExpired?.();
    }
  }, [activeRelayError, onRelaySessionExpired]);

  const relaySubMeter = useMemo(
    () =>
      relaySubscriptions.data
        ? primarySubscriptionMeter(relaySubscriptions.data)
        : null,
    [relaySubscriptions.data],
  );

  const lastRefreshKeyRef = useRef(refreshKey);
  const lastRelayRefreshRef = useRef(0);
  const refetchRelayDashboard = relayDashboard.refetch;
  const refetchRelaySubscriptions = relaySubscriptions.refetch;

  const handleManualRelayRefresh = () => {
    setLocalSessionExpired(false);
    lastRelayRefreshRef.current = Date.now();
    onRetryRelayStatus?.();
    void refetchRelayDashboard();
    void refetchRelaySubscriptions();
  };

  useEffect(() => {
    if (visible && refreshKey !== lastRefreshKeyRef.current) {
      lastRefreshKeyRef.current = refreshKey;
      setLocalSessionExpired(false);
      void refetch();
      const nowMs = Date.now();
      if (
        luchikeySignedIn &&
        relayStatusReady &&
        !relaySessionExpired &&
        nowMs - lastRelayRefreshRef.current >= RELAY_REFRESH_THROTTLE_MS
      ) {
        lastRelayRefreshRef.current = nowMs;
        void refetchRelayDashboard();
        void refetchRelaySubscriptions();
      }
    }
  }, [
    visible,
    refreshKey,
    refetch,
    luchikeySignedIn,
    relayStatusReady,
    relaySessionExpired,
    refetchRelayDashboard,
    refetchRelaySubscriptions,
  ]);

  const tickFormatter = useMemo(
    () => createUsageTrendTokenTickFormatter(locale),
    [locale],
  );
  const chartData = useMemo(() => {
    if (!data) return [];
    const points = buildUsageTrendChartData(data.trends, {
      isHourly: data.endDate - data.startDate <= DAY_SECONDS,
      dateLocale: locale,
      startDate: data.startDate,
      endDate: data.endDate,
    });
    return bucketize(points, MAX_BARS).map((point) => ({
      ...point,
      // 金额先换算成显示币种，刻度才整齐
      costShown: point.cost == null ? null : point.cost * rate,
    }));
  }, [data, locale, rate]);

  const maxCostShown = useMemo(
    () =>
      chartData.reduce(
        (max, point) =>
          typeof point.costShown === "number" && point.costShown > max
            ? point.costShown
            : max,
        0,
      ),
    [chartData],
  );

  const formatCostTick = (value: unknown) => {
    const numeric = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(numeric)) return "";
    if (numeric === 0) return `${currencySymbol}0`;
    if (maxCostShown > 0 && maxCostShown < 0.1) {
      return `${currencySymbol}${numeric.toFixed(3)}`;
    }
    if (maxCostShown > 0 && maxCostShown < 1) {
      return `${currencySymbol}${numeric.toFixed(2)}`;
    }
    if (maxCostShown > 0 && maxCostShown < 10) {
      return `${currencySymbol}${numeric.toFixed(1)}`;
    }
    return `${currencySymbol}${formatUsageTrendTokenTickLabel(numeric, tickFormatter)}`;
  };

  const summary = data?.summary;
  // 显示币种的符号（从 0 的刻度里取，跟着设置里的币种）
  const currencySymbol = moneyTick(0).replace(/[\d.,\s-]/g, "");
  const rangeLabel = getUsageRangePresetLabel(range, t);
  const dataKey =
    metric === "cost"
      ? "costShown"
      : metric === "requests"
        ? "requests"
        : "tokens";
  const formatValue = (point: UsageTrendChartPoint) =>
    metric === "cost"
      ? money(point.cost, 4)
      : metric === "requests"
        ? fmtInt(point.requests, locale)
        : formatTokensCompact(point.tokens, locale);

  const relaySubExhausted = Boolean(
    relaySubMeter && relaySubMeter.remainingPercent <= 0,
  );
  const relayFetching =
    relayDashboard.isFetching || relaySubscriptions.isFetching;
  const relayErrorText =
    relayErrorKind === "sessionExpired"
      ? t("luchikey.shell.tray.sessionExpired")
      : relayErrorKind === "credentialStoreBusy"
        ? t("luchikey.shell.tray.credentialStoreBusy")
        : t("luchikey.shell.tray.relayLoadFailed");

  return (
    <div className="flex flex-col gap-2.5 px-3 pb-3">
      {luchikeySignedIn && (relayDashboard.data || relayErrorKind) && (
        <section
          data-testid="tray-relay-today-summary"
          aria-label={t("luchikey.shell.tray.relayTodayTitle")}
          className="rounded-xl bg-black/[0.04] px-2.5 py-2 dark:bg-white/[0.06]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-foreground">
              {t("luchikey.shell.tray.relayTodayTitle")}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {relayDashboard.data && (
                <span className="text-[11px] font-semibold tabular-nums text-emerald-800 dark:text-emerald-400">
                  {t("luchikey.shell.tray.relayBalance", {
                    amount: formatUsd(
                      relayDashboard.data.availableBalance,
                      locale,
                    ),
                  })}
                </span>
              )}
              <button
                type="button"
                data-testid="tray-relay-refresh"
                aria-label={t("luchikey.shell.tray.refreshRelay")}
                title={t("luchikey.shell.tray.refreshRelay")}
                disabled={relayFetching}
                onClick={handleManualRelayRefresh}
                className="relative flex h-5 w-5 items-center justify-center rounded-md text-muted-foreground before:absolute before:-inset-1 before:content-[''] motion-safe:transition-colors hover:bg-black/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 dark:hover:bg-white/[0.1]"
              >
                <RefreshCw
                  className={cn(
                    "h-3 w-3",
                    relayFetching && "motion-safe:animate-spin",
                  )}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>
          {relayDashboard.data && (
            <>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <span
                  data-testid="tray-relay-today-cost"
                  className="text-[16px] font-semibold leading-5 tabular-nums text-foreground"
                >
                  {formatUsd(relayDashboard.data.todayActualCost, locale)}
                </span>
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {t("luchikey.shell.tray.relayTodayRequests", {
                    n: fmtInt(relayDashboard.data.todayRequests, locale),
                  })}
                </span>
              </div>
              {relaySubMeter && (
                <div
                  data-testid="tray-relay-usage-sub-meter"
                  className="mt-1.5 flex items-center gap-2"
                >
                  <span
                    className={cn(
                      "truncate text-[10.5px] tabular-nums",
                      relaySubExhausted
                        ? "font-medium text-red-700 dark:text-[var(--danger-text)]"
                        : "text-muted-foreground",
                    )}
                  >
                    {relaySubExhausted
                      ? t("luchikey.shell.tray.subscriptionExhausted", {
                          group: relaySubMeter.groupName,
                        })
                      : t("luchikey.shell.tray.subscriptionLeft", {
                          group: relaySubMeter.groupName,
                          percent: relaySubMeter.remainingPercent,
                        })}
                  </span>
                  <span
                    data-testid="tray-relay-usage-sub-track"
                    data-exhausted={relaySubExhausted ? "true" : undefined}
                    className={cn(
                      "ms-auto h-1.5 w-16 shrink-0 overflow-hidden rounded-full",
                      relaySubExhausted
                        ? "bg-red-500/25 ring-1 ring-inset ring-red-500/50 dark:bg-red-500/30 dark:ring-red-400/50"
                        : "bg-black/10 dark:bg-white/15",
                    )}
                  >
                    <span
                      data-testid="tray-relay-usage-sub-bar"
                      data-exhausted={relaySubExhausted ? "true" : undefined}
                      className={cn(
                        "block h-full rounded-full",
                        !relaySubExhausted && "min-w-[3px]",
                        relaySubExhausted
                          ? "bg-red-600 dark:bg-red-400"
                          : relaySubMeter.remainingPercent <= 20
                            ? "bg-amber-700 dark:bg-amber-500"
                            : "bg-blue-600 dark:bg-[#6f95ff]",
                      )}
                      style={{
                        width: relaySubExhausted
                          ? "100%"
                          : `${relaySubMeter.remainingPercent}%`,
                      }}
                    />
                  </span>
                </div>
              )}
            </>
          )}
          {relayErrorKind && (
            <div
              role="status"
              data-testid="tray-usage-relay-error"
              data-error-kind={relayErrorKind}
              className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-800 dark:text-amber-300"
            >
              <span className="flex min-w-0 items-center gap-1">
                <AlertTriangle
                  className="h-3 w-3 shrink-0"
                  aria-hidden="true"
                />
                <span className="truncate">{relayErrorText}</span>
              </span>
              {relayErrorKind === "sessionExpired" ? (
                <button
                  type="button"
                  data-testid="tray-usage-relay-relogin"
                  onClick={() => onAction?.("nav:page:lkHome")}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md bg-white/80 px-1.5 py-0.5 text-[10.5px] font-semibold text-foreground shadow-sm hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-white/[0.14] dark:hover:bg-white/[0.22]"
                >
                  <LogIn className="h-3 w-3" aria-hidden="true" />
                  <span>{t("luchikey.shell.tray.reSignIn")}</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="tray-usage-relay-retry"
                  onClick={handleManualRelayRefresh}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md bg-white/80 px-1.5 py-0.5 text-[10.5px] font-semibold text-foreground shadow-sm hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-white/[0.14] dark:hover:bg-white/[0.22]"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  <span>{t("luchikey.shell.tray.retry")}</span>
                </button>
              )}
            </div>
          )}
        </section>
      )}

      <div
        data-testid="tray-local-usage-header"
        className="flex flex-col gap-0.5 px-0.5"
      >
        <div className="text-[11px] font-semibold text-muted-foreground">
          {t("luchikey.shell.tray.localProxyTitle")}
        </div>
        {luchikeySignedIn && (
          <div className="text-[10.5px] leading-3.5 text-muted-foreground">
            {t("luchikey.shell.tray.localProxyHint")}
          </div>
        )}
      </div>

      <Segmented
        label={t("usage.timeRange")}
        value={range}
        onChange={(next) => {
          setRange(next);
          remember(RANGE_KEY, next);
        }}
        options={RANGES.map((value) => ({
          value,
          label: getUsageRangePresetLabel(value, t),
        }))}
      />

      {!summary && isLoading ? (
        <div className="flex h-40 items-center justify-center text-muted-foreground">
          <Loader2 className="h-4 w-4 motion-safe:animate-spin" />
        </div>
      ) : isError ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-lg bg-black/[0.04] px-3 py-5 text-center dark:bg-white/[0.06]">
          <div className="text-xs font-medium text-danger-text">
            {t("usage.queryFailed")}
          </div>
          <div className="max-w-full break-words text-[11px] text-muted-foreground">
            {extractErrorMessage(error) || t("common.unknown")}
          </div>
          <button
            type="button"
            onClick={() => void refetch()}
            className="rounded-md bg-white px-2.5 py-1 text-xs font-medium text-foreground shadow-sm motion-safe:transition-colors hover:bg-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-white/[0.16] dark:hover:bg-white/[0.24]"
          >
            {t("common.retry")}
          </button>
        </div>
      ) : !summary || summary.totalRequests === 0 ? (
        <div className="flex h-24 items-center justify-center text-xs text-muted-foreground">
          {t("usage.noData")}
        </div>
      ) : (
        <>
          {/* 上半：汇总四格，Tokens 的细分用小字写在格子里 */}
          <div className="grid grid-cols-2 gap-1.5">
            <Stat
              label={t("usage.totalCost")}
              value={money(summary.totalCost, 2)}
            />
            <Stat
              label={t("usage.totalRequests")}
              value={fmtInt(summary.totalRequests, locale)}
            />
            <Stat
              label={t("usage.realTotal")}
              value={formatTokensCompact(summary.realTotalTokens, locale)}
              detail={`${t("usage.inputTokens")} ${formatTokensCompact(summary.totalInputTokens, locale)} · ${t("usage.outputTokens")} ${formatTokensCompact(summary.totalOutputTokens, locale)}`}
            />
            <Stat
              label={t("usage.cacheHitRate")}
              value={formatHitRatePercent(summary.cacheHitRate)}
              detail={`${t("usage.cacheWrite")} ${formatTokensCompact(summary.totalCacheCreationTokens, locale)} · ${t("usage.cacheRead")} ${formatTokensCompact(summary.totalCacheReadTokens, locale)}`}
            />
          </div>
          {/* 下半：按时间的明细 */}
          <div className="rounded-lg bg-black/[0.04] px-2 pb-1 pt-2 dark:bg-white/[0.06]">
            <div className="mb-1 flex items-center gap-2 px-1">
              <span className="truncate text-[11px] font-medium text-muted-foreground">
                {t("usage.trend.title", { range: rangeLabel })}
              </span>
              <div className="ms-auto">
                <Segmented
                  size="sm"
                  label={t("usage.trend.metricLabel")}
                  value={metric}
                  onChange={(next) => {
                    setMetric(next);
                    remember(METRIC_KEY, next);
                  }}
                  options={[
                    { value: "tokens", label: t("usage.trend.tokens") },
                    { value: "requests", label: t("usage.trend.requests") },
                    { value: "cost", label: t("usage.trend.cost") },
                  ]}
                />
              </div>
            </div>
            <div className="h-[128px]">
              <ResponsiveContainer width="100%" height="100%">
                <Chart
                  data={chartData}
                  margin={{ top: 4, right: 4, bottom: 0, left: 0 }}
                >
                  <XAxis
                    dataKey="xKey"
                    tickFormatter={(key: string) =>
                      chartData.find((p) => p.xKey === key)?.label ?? key
                    }
                    tick={{ fill: "currentColor", fontSize: 10, opacity: 0.75 }}
                    tickLine={false}
                    axisLine={false}
                    interval="preserveStartEnd"
                    minTickGap={24}
                  />
                  <YAxis
                    width="auto"
                    tick={{ fill: "currentColor", fontSize: 10, opacity: 0.75 }}
                    tickLine={false}
                    axisLine={false}
                    tickCount={3}
                    tickFormatter={(value: unknown) =>
                      metric === "cost"
                        ? formatCostTick(value)
                        : formatUsageTrendTokenTickLabel(value, tickFormatter)
                    }
                  />
                  <Tooltip
                    cursor={
                      chartType === "bar"
                        ? { fill: "rgba(127,127,127,0.12)" }
                        : {
                            stroke: "rgba(127,127,127,0.5)",
                            strokeDasharray: "3 3",
                          }
                    }
                    content={({ active, payload }) => {
                      const point = payload?.[0]?.payload as
                        | UsageTrendChartPoint
                        | undefined;
                      if (!active || !point) return null;
                      return (
                        <div className="rounded-md bg-popover px-2 py-1 text-[11px] text-popover-foreground shadow-md">
                          <div className="font-medium">
                            {point.tooltipLabel ?? point.label}
                          </div>
                          <div className="tabular-nums">
                            {formatValue(point)}
                          </div>
                        </div>
                      );
                    }}
                  />
                  {chartType === "bar" ? (
                    <Bar
                      dataKey={dataKey}
                      fill="var(--tp-chart-accent)"
                      radius={[3, 3, 0, 0]}
                      maxBarSize={18}
                      isAnimationActive={false}
                    />
                  ) : (
                    <Area
                      type="monotone"
                      dataKey={dataKey}
                      stroke="var(--tp-chart-accent)"
                      strokeWidth={2}
                      fill="var(--tp-chart-accent)"
                      fillOpacity={0.16}
                      dot={chartData.length === 1 ? { r: 3 } : false}
                      activeDot={{ r: 3 }}
                      isAnimationActive={false}
                    />
                  )}
                </Chart>
              </ResponsiveContainer>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
