import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useTranslation } from "react-i18next";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Columns3,
  RotateCw,
} from "lucide-react";
import {
  FormErrorAlert,
  PillButton,
  StatusPill,
} from "@/components/luchikey/kit";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { UsageLog, UsageSort } from "@/lib/api/relayUsage";
import { formatCount, formatDateTime } from "@/lib/luchikey/format";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  formatCost,
  formatDuration,
  modelChain,
  netCost,
  refundBadge,
} from "@/lib/luchikey/usageFormat";
import { contentRejected } from "@/lib/luchikey/usageImage";
import { displayDurationMs, displayFirstMs } from "@/lib/luchikey/usageLatency";
import { formatReasoningEffort } from "@/lib/luchikey/usageTier";
import { cn } from "@/lib/utils";
import type { UsageLogsQuery } from "./UsageLogList";
import { UsageLogDetail } from "./UsageLogDetail";
import { formatCacheRate } from "./usageExportCsv";
import { rowSubtitleModel, rowTokensLine } from "./usageRowFormat";
import { formatTps, outputTps } from "./usageRowMetrics";
import {
  USAGE_TABLE_COLUMNS,
  readHiddenUsageColumns,
  writeHiddenUsageColumns,
  type UsageColumnDef,
  type UsageColumnId,
} from "./usageTableColumns";
import { requestTypeOf, uniqueById } from "./usageText";
import { useUsageDisplaySettings } from "./useUsageDisplaySettings";

const ROW_COST_DIGITS = 6;
/** 超过此行数且挂载于页面滚动容器内时启用虚拟滚动，避免无限分页累积上万 DOM 节点 */
const VIRTUALIZE_MIN_ROWS = 30;
const COLLAPSED_ROW_ESTIMATE_PX = 52;
const EXPANDED_ROW_ESTIMATE_PX = 340;
const VIRTUAL_INITIAL_RECT = { width: 1000, height: 720 };

export function UsageLogTable({
  logs,
  sort,
  onSortChange,
}: {
  logs: UsageLogsQuery;
  sort: UsageSort;
  onSortChange: (next: UsageSort) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [open, setOpen] = useState<number | null>(null);
  const [hidden, setHidden] = useState<UsageColumnId[]>(readHiddenUsageColumns);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  const [scrollParent, setScrollParent] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const { showCacheRate, showUpstreamResponseModel, showLongContextBadge } =
    useUsageDisplaySettings();

  const pages = logs.data?.pages;
  const items = useMemo(
    () => uniqueById((pages ?? []).flatMap((page) => page.items)),
    [pages],
  );
  const total = pages?.[0]?.total ?? 0;
  const hasRows = items.length > 0;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const parent = el.closest<HTMLElement>(".lk-page-scroll, #main-content");
    setScrollParent(parent);
    if (!parent) return;

    const measureOffset = () => {
      const target = tbodyRef.current ?? el;
      const offset =
        target.getBoundingClientRect().top -
        parent.getBoundingClientRect().top +
        parent.scrollTop;
      const rounded = Math.max(0, Math.round(offset));
      setScrollMargin((prev) => (prev === rounded ? prev : rounded));
    };
    measureOffset();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureOffset);
    observer.observe(parent);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasRows]);

  const shouldVirtualize =
    scrollParent !== null && items.length > VIRTUALIZE_MIN_ROWS;
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? items.length : 0,
    getScrollElement: () => scrollParent,
    estimateSize: (index) =>
      items[index]?.id === open
        ? EXPANDED_ROW_ESTIMATE_PX
        : COLLAPSED_ROW_ESTIMATE_PX,
    getItemKey: (index) => items[index]?.id ?? index,
    overscan: 8,
    scrollMargin,
    initialRect: VIRTUAL_INITIAL_RECT,
  });

  useEffect(() => {
    if (shouldVirtualize) {
      virtualizer.measure();
    }
  }, [open, shouldVirtualize, virtualizer]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const syncViewportWidth = () => {
      if (el.clientWidth > 0) {
        el.style.setProperty("--lk-table-viewport-w", `${el.clientWidth}px`);
      } else {
        el.style.removeProperty("--lk-table-viewport-w");
      }
    };
    syncViewportWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncViewportWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasRows]);

  const toggleColumn = (id: UsageColumnId) => {
    setHidden((prev) => {
      const next = prev.includes(id)
        ? prev.filter((item) => item !== id)
        : [...prev, id];
      writeHiddenUsageColumns(next);
      return next;
    });
  };

  const visibleColumns = useMemo(
    () =>
      USAGE_TABLE_COLUMNS.filter(
        (col) => col.fixed || !hidden.includes(col.id),
      ),
    [hidden],
  );
  const toggleableColumns = useMemo(
    () => USAGE_TABLE_COLUMNS.filter((col) => !col.fixed),
    [],
  );
  const handleToggleRow = useCallback((id: number) => {
    setOpen((current) => (current === id ? null : id));
  }, []);

  const handleSort = (col: UsageColumnDef) => {
    if (!col.sortField) return;
    if (sort.by === col.sortField) {
      onSortChange({
        by: col.sortField,
        order: sort.order === "asc" ? "desc" : "asc",
      });
    } else {
      onSortChange({
        by: col.sortField,
        order: col.defaultOrder ?? "desc",
      });
    }
  };

  if (logs.isError && items.length === 0) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <FormErrorAlert>
          {t("luchikey.usage.records.loadFailed", {
            error: relayErrorMessage(t, logs.error),
          })}
        </FormErrorAlert>
        <PillButton
          variant="outline"
          icon={RotateCw}
          loading={logs.isFetching}
          onClick={() => void logs.refetch()}
        >
          {t("luchikey.home.retry")}
        </PillButton>
      </div>
    );
  }

  if (!logs.data) {
    return (
      <div aria-hidden="true" className="flex flex-col gap-2">
        {[0, 1, 2, 3].map((index) => (
          <div
            key={index}
            className="h-[48px] rounded-[12px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
          />
        ))}
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <p className="m-0 py-8 text-center text-[13px] text-[var(--lk-ink-3)]">
        {t("luchikey.usage.records.empty")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
          {t("luchikey.usage.records.total", {
            total: formatCount(total, locale),
          })}
        </p>
        <Popover>
          <PopoverTrigger asChild>
            <PillButton variant="outline" size="sm" icon={Columns3}>
              {t("luchikey.usageDetail.table.columns")}
            </PillButton>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-[200px] rounded-2xl p-2">
            <div className="flex flex-col gap-1">
              {toggleableColumns.map((col) => {
                const checked = !hidden.includes(col.id);
                return (
                  <label
                    key={col.id}
                    className="flex cursor-pointer items-center gap-2 rounded-xl px-2 py-1.5 text-[12.5px] text-[var(--lk-ink-1)] hover:bg-[var(--lk-fill)]"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleColumn(col.id)}
                      className="ui-checkbox"
                    />
                    <span>{t(col.labelKey)}</span>
                  </label>
                );
              })}
            </div>
          </PopoverContent>
        </Popover>
      </div>

      <div ref={scrollRef} className="overflow-x-auto">
        <table
          className={cn(
            "w-full border-collapse text-start text-[12.5px]",
            visibleColumns.length > 5 ? "min-w-[960px]" : "min-w-full",
          )}
        >
          <thead>
            <tr className="border-b border-[var(--lk-chart-grid)]">
              {visibleColumns.map((col) => {
                const isSorted = col.sortField && sort.by === col.sortField;
                const ariaSort = col.sortField
                  ? isSorted
                    ? sort.order === "asc"
                      ? "ascending"
                      : "descending"
                    : "none"
                  : undefined;
                return (
                  <th
                    key={col.id}
                    scope="col"
                    aria-sort={ariaSort}
                    className={cn(
                      "sticky top-0 z-10 bg-[var(--lk-panel)] px-2.5 py-2 text-[12px] font-semibold text-[var(--lk-ink-3)]",
                      col.align === "end" ? "text-end" : "text-start",
                    )}
                  >
                    {col.sortField ? (
                      <button
                        type="button"
                        onClick={() => handleSort(col)}
                        className="inline-flex items-center gap-1 font-semibold text-[var(--lk-ink-3)] hover:text-[var(--lk-ink-1)]"
                      >
                        <span>{t(col.labelKey)}</span>
                        {isSorted &&
                          (sort.order === "asc" ? (
                            <ArrowUp className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <ArrowDown className="h-3 w-3" aria-hidden="true" />
                          ))}
                      </button>
                    ) : (
                      t(col.labelKey)
                    )}
                  </th>
                );
              })}
              <th
                scope="col"
                className="sticky right-0 top-0 z-20 w-[36px] bg-[var(--lk-panel)] px-1 py-2"
              >
                <span className="sr-only">
                  {t("luchikey.usageDetail.table.details")}
                </span>
              </th>
            </tr>
          </thead>
          <tbody ref={tbodyRef}>
            {(() => {
              const virtualItems = shouldVirtualize
                ? virtualizer.getVirtualItems()
                : [];
              if (shouldVirtualize && virtualItems.length > 0) {
                const paddingTop = Math.max(
                  0,
                  virtualItems[0].start - virtualizer.options.scrollMargin,
                );
                const paddingBottom = Math.max(
                  0,
                  virtualizer.getTotalSize() -
                    (virtualItems[virtualItems.length - 1].end -
                      virtualizer.options.scrollMargin),
                );
                const colSpan = visibleColumns.length + 1;
                return (
                  <>
                    {paddingTop > 0 && (
                      <tr aria-hidden="true" data-virtual-spacer="top">
                        <td
                          colSpan={colSpan}
                          style={{ height: paddingTop, padding: 0, border: 0 }}
                        />
                      </tr>
                    )}
                    {virtualItems.map((virtualRow) => {
                      const log = items[virtualRow.index];
                      if (!log) return null;
                      return (
                        <UsageTableRow
                          key={log.id}
                          log={log}
                          columns={visibleColumns}
                          showCacheRate={showCacheRate}
                          showUpstreamResponseModel={showUpstreamResponseModel}
                          showLongContextBadge={showLongContextBadge}
                          expanded={open === log.id}
                          onToggle={handleToggleRow}
                        />
                      );
                    })}
                    {paddingBottom > 0 && (
                      <tr aria-hidden="true" data-virtual-spacer="bottom">
                        <td
                          colSpan={colSpan}
                          style={{
                            height: paddingBottom,
                            padding: 0,
                            border: 0,
                          }}
                        />
                      </tr>
                    )}
                  </>
                );
              }
              return items.map((log) => (
                <UsageTableRow
                  key={log.id}
                  log={log}
                  columns={visibleColumns}
                  showCacheRate={showCacheRate}
                  showUpstreamResponseModel={showUpstreamResponseModel}
                  showLongContextBadge={showLongContextBadge}
                  expanded={open === log.id}
                  onToggle={handleToggleRow}
                />
              ));
            })()}
          </tbody>
        </table>
      </div>

      {logs.hasNextPage && (
        <PillButton
          variant="link"
          className="self-center"
          loading={logs.isFetchingNextPage}
          onClick={() => void logs.fetchNextPage()}
        >
          {t("luchikey.usage.records.more")}
        </PillButton>
      )}
      {logs.isError && (
        <div className="flex flex-wrap items-center gap-3">
          <FormErrorAlert>
            {t("luchikey.usage.records.loadFailed", {
              error: relayErrorMessage(t, logs.error),
            })}
          </FormErrorAlert>
          <PillButton
            variant="outline"
            size="sm"
            icon={RotateCw}
            loading={logs.isFetching || logs.isFetchingNextPage}
            onClick={() =>
              void (logs.isFetchNextPageError
                ? logs.fetchNextPage()
                : logs.refetch())
            }
          >
            {t("luchikey.home.retry")}
          </PillButton>
        </div>
      )}
    </div>
  );
}

const UsageTableRow = memo(function UsageTableRow({
  log,
  columns,
  showCacheRate,
  showUpstreamResponseModel,
  showLongContextBadge,
  expanded,
  onToggle,
}: {
  log: UsageLog;
  columns: readonly UsageColumnDef[];
  showCacheRate: boolean;
  showUpstreamResponseModel: boolean;
  showLongContextBadge: boolean;
  expanded: boolean;
  onToggle: (id: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const detailId = useId();

  const renderCell = (col: UsageColumnDef) => {
    switch (col.id) {
      case "time":
        return (
          <span className="lk-num whitespace-nowrap text-[12px] text-[var(--lk-ink-2)]">
            {formatDateTime(log.createdAt, locale)}
          </span>
        );
      case "model": {
        const models = modelChain(log.model);
        const subtitle = rowSubtitleModel(log, showUpstreamResponseModel, t);
        return (
          <div className="flex max-w-[240px] flex-col">
            <span
              title={log.model}
              className="truncate font-bold text-[var(--lk-ink-1)]"
            >
              {models.join(" → ") || "—"}
            </span>
            {subtitle && (
              <span
                title={subtitle.title}
                className="truncate text-[11.5px] text-[var(--lk-ink-3)]"
              >
                {subtitle.text}
              </span>
            )}
          </div>
        );
      }
      case "key":
        return (
          <span className="block max-w-[140px] truncate text-[12px] text-[var(--lk-ink-2)]">
            {log.apiKeyName ?? t("luchikey.usage.records.noKey")}
          </span>
        );
      case "group": {
        const displayGroup = log.groupName
          ? formatLocalizedGroupName(log.groupName, locale)
          : "—";
        return (
          <span
            title={displayGroup !== "—" ? displayGroup : undefined}
            className="block max-w-[120px] truncate text-[12px] text-[var(--lk-ink-2)]"
          >
            {displayGroup}
          </span>
        );
      }
      case "type": {
        const reqType = requestTypeOf(log);
        return (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[12px] text-[var(--lk-ink-2)]">
              {t(`luchikey.usage.requestType.${reqType}`)}
            </span>
            {log.nativeCompaction && (
              <StatusPill
                tone="off"
                size="sm"
                title={t("luchikey.usageDetail.compactionTitle")}
              >
                {t("luchikey.usageDetail.compaction")}
              </StatusPill>
            )}
          </div>
        );
      }
      case "billing":
        return (
          <span className="whitespace-nowrap text-[12px] text-[var(--lk-ink-2)]">
            {log.billingMode
              ? t(`luchikey.usage.billingMode.${log.billingMode}`, {
                  defaultValue: log.billingMode,
                })
              : "—"}
          </span>
        );
      case "tokens": {
        const info = rowTokensLine(log, t, locale);
        return (
          <div className="lk-num flex flex-col text-[12px] text-[var(--lk-ink-2)]">
            <span title={info.title} className="whitespace-nowrap">
              {info.text}
            </span>
            {contentRejected(log) && (
              <StatusPill
                tone="warn"
                size="sm"
                title={t("luchikey.usageDetail.image.sources.content_rejected")}
              >
                {t("luchikey.usageDetail.image.rejected")}
              </StatusPill>
            )}
          </div>
        );
      }
      case "cost": {
        const refund = refundBadge(log);
        return (
          <div className="flex flex-col items-end gap-0.5">
            <span className="lk-num font-extrabold text-[var(--lk-ink-1)]">
              {formatCost(netCost(log), ROW_COST_DIGITS, locale)}
            </span>
            <div className="flex flex-wrap justify-end gap-1">
              {refund && (
                <StatusPill
                  tone={
                    refund === "pending" || refund === "partial" ? "warn" : "ok"
                  }
                  size="sm"
                >
                  {t(`luchikey.usage.refund.${refund}`)}
                </StatusPill>
              )}
              {log.longContext && showLongContextBadge && (
                <StatusPill tone="info" size="sm">
                  {t("luchikey.usage.records.longContext")}
                </StatusPill>
              )}
              {log.billingType === 1 && (
                <StatusPill tone="cyan" size="sm">
                  {t("luchikey.usage.records.subscription")}
                </StatusPill>
              )}
            </div>
          </div>
        );
      }
      case "latency": {
        const firstMs = displayFirstMs(log);
        const durMs = displayDurationMs(log);
        const tps = outputTps(log);
        const cache = showCacheRate ? formatCacheRate(log) : "";
        const subParts = [
          tps !== null
            ? t("luchikey.usage.records.tps", { value: formatTps(tps) })
            : null,
          cache
            ? t("luchikey.usage.records.cacheRate", { value: cache })
            : null,
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <div className="lk-num flex flex-col text-[11.5px] leading-4 text-[var(--lk-ink-2)]">
            <span className="whitespace-nowrap">
              {firstMs !== null
                ? t("luchikey.usageDetail.table.firstToken", {
                    value: formatDuration(firstMs, locale),
                  })
                : "—"}
            </span>
            <span className="whitespace-nowrap text-[var(--lk-ink-3)]">
              {durMs !== null
                ? t("luchikey.usageDetail.table.duration", {
                    value: formatDuration(durMs, locale),
                  })
                : "—"}
            </span>
            {subParts && (
              <span className="whitespace-nowrap text-[var(--lk-ink-3)]">
                {subParts}
              </span>
            )}
          </div>
        );
      }
      case "reasoning":
        return (
          <span className="text-[12px] text-[var(--lk-ink-2)]">
            {formatReasoningEffort(log.reasoningEffort) ?? "—"}
          </span>
        );
      case "endpoint":
        return (
          <span
            title={log.endpoint ?? undefined}
            className="block max-w-[140px] truncate font-mono text-[11.5px] text-[var(--lk-ink-2)]"
          >
            {log.endpoint ?? "—"}
          </span>
        );
      case "ip":
        return (
          <span className="lk-num whitespace-nowrap text-[12px] text-[var(--lk-ink-2)]">
            {log.ipAddress ?? "—"}
          </span>
        );
      case "userAgent":
        return (
          <span
            title={log.userAgent ?? undefined}
            className="block max-w-[180px] truncate text-[12px] text-[var(--lk-ink-3)]"
          >
            {log.userAgent ?? "—"}
          </span>
        );
    }
  };

  const handleRowClick = (event: React.MouseEvent<HTMLTableRowElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea")) return;
    if (window.getSelection?.()?.toString().trim()) return;
    onToggle(log.id);
  };

  const handleRowKeyDown = (
    event: React.KeyboardEvent<HTMLTableRowElement>,
  ) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      target !== event.currentTarget &&
      target.closest("button, a, input, select, textarea")
    ) {
      return;
    }
    event.preventDefault();
    onToggle(log.id);
  };

  return (
    <Fragment>
      <tr
        tabIndex={0}
        aria-expanded={expanded}
        aria-controls={expanded ? detailId : undefined}
        onClick={handleRowClick}
        onKeyDown={handleRowKeyDown}
        className="group min-h-[44px] cursor-pointer border-b border-[var(--lk-chart-grid)] hover:bg-[var(--lk-fill)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--lk-link)]"
      >
        {columns.map((col) => (
          <td
            key={col.id}
            className={cn(
              "px-2.5 py-2 align-middle",
              col.align === "end" && "text-end",
            )}
          >
            {renderCell(col)}
          </td>
        ))}
        <td className="sticky right-0 z-[1] w-[36px] bg-[var(--lk-panel)] px-1 py-2 text-center align-middle group-hover:bg-[var(--lk-fill)]">
          <button
            type="button"
            aria-label={t("luchikey.usageDetail.table.details")}
            aria-expanded={expanded}
            aria-controls={expanded ? detailId : undefined}
            onClick={(event) => {
              event.stopPropagation();
              onToggle(log.id);
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--lk-ink-icon)] hover:bg-[var(--lk-fill)]"
          >
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "h-4 w-4 motion-safe:transition-transform",
                expanded && "rotate-180",
              )}
            />
          </button>
        </td>
      </tr>
      {expanded && (
        <tr className="border-b border-[var(--lk-chart-grid)]">
          <td colSpan={columns.length + 1} className="p-0">
            <div
              data-testid="lk-usage-table-detail-viewport"
              className="sticky left-0 box-border max-w-full px-2 py-2"
              style={{ width: "var(--lk-table-viewport-w, 100%)" }}
            >
              <UsageLogDetail log={log} id={detailId} />
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
});
