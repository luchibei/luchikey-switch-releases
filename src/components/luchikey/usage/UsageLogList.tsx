import {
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
import type {
  InfiniteData,
  UseInfiniteQueryResult,
} from "@tanstack/react-query";
import { ChevronDown, RotateCw } from "lucide-react";
import {
  FormErrorAlert,
  PillButton,
  StatusPill,
} from "@/components/luchikey/kit";
import type { Page } from "@/lib/api/relayGateway";
import type { UsageLog } from "@/lib/api/relayUsage";
import { formatCount, formatDateTime } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  formatCost,
  modelChain,
  netCost,
  refundBadge,
} from "@/lib/luchikey/usageFormat";
import { contentRejected } from "@/lib/luchikey/usageImage";
import { cn } from "@/lib/utils";
import { UsageLogDetail } from "./UsageLogDetail";
import {
  rowSpeedLine,
  rowSubtitleModel,
  rowTokensLine,
} from "./usageRowFormat";
import { uniqueById } from "./usageText";
import { useUsageDisplaySettings } from "./useUsageDisplaySettings";

/** 列表里每条的花费写几位小数（和网页控制台的表格一样） */
const ROW_COST_DIGITS = 6;
/** 超过此行数且挂载于页面滚动容器内时启用虚拟滚动，避免无限分页累积上万 DOM 节点 */
const VIRTUALIZE_MIN_ROWS = 30;
const COLLAPSED_ROW_ESTIMATE_PX = 64;
const EXPANDED_ROW_ESTIMATE_PX = 360;
const VIRTUAL_INITIAL_RECT = { width: 1000, height: 720 };

export type UsageLogsQuery = UseInfiniteQueryResult<
  InfiniteData<Page<UsageLog>>,
  unknown
>;

/** 用量明细：一条一行，点开看详情；「加载更多」接着往下翻 */
export function UsageLogList({ logs }: { logs: UsageLogsQuery }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [open, setOpen] = useState<number | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [scrollParent, setScrollParent] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const { showCacheRate, showUpstreamResponseModel, showLongContextBadge } =
    useUsageDisplaySettings();
  const pages = logs.data?.pages;
  // 分页按偏移量：翻页之间有新记录时同一条会出现两次，按 id 去掉
  const items = useMemo(
    () => uniqueById((pages ?? []).flatMap((page) => page.items)),
    [pages],
  );
  const total = pages?.[0]?.total ?? 0;
  const hasRows = items.length > 0;
  const handleToggle = useCallback((id: number) => {
    setOpen((current) => (current === id ? null : id));
  }, []);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const parent = el.closest<HTMLElement>(".lk-page-scroll, #main-content");
    setScrollParent(parent);
    if (!parent) return;

    const measureOffset = () => {
      const offset =
        el.getBoundingClientRect().top -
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
            className="h-[58px] rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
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
      <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
        {t("luchikey.usage.records.total", {
          total: formatCount(total, locale),
        })}
      </p>
      {(() => {
        const virtualItems = shouldVirtualize
          ? virtualizer.getVirtualItems()
          : [];
        const isVirtualized = shouldVirtualize && virtualItems.length > 0;
        const paddingTop = isVirtualized
          ? Math.max(
              0,
              virtualItems[0].start - virtualizer.options.scrollMargin,
            )
          : 0;
        const paddingBottom = isVirtualized
          ? Math.max(
              0,
              virtualizer.getTotalSize() -
                (virtualItems[virtualItems.length - 1].end -
                  virtualizer.options.scrollMargin),
            )
          : 0;
        const renderedItems = isVirtualized
          ? virtualItems
              .map((virtualRow) => items[virtualRow.index])
              .filter((log): log is UsageLog => Boolean(log))
          : items;
        return (
          <ul
            ref={listRef}
            data-virtualized={isVirtualized ? "true" : undefined}
            style={isVirtualized ? { paddingTop, paddingBottom } : undefined}
            className="m-0 flex list-none flex-col gap-1.5 p-0"
          >
            {renderedItems.map((log) => (
              <UsageLogRow
                key={log.id}
                log={log}
                showCacheRate={showCacheRate}
                showUpstreamResponseModel={showUpstreamResponseModel}
                showLongContextBadge={showLongContextBadge}
                expanded={open === log.id}
                onToggle={handleToggle}
              />
            ))}
          </ul>
        );
      })()}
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

const UsageLogRow = memo(function UsageLogRow({
  log,
  showCacheRate,
  showUpstreamResponseModel,
  showLongContextBadge,
  expanded,
  onToggle,
}: {
  log: UsageLog;
  showCacheRate: boolean;
  showUpstreamResponseModel: boolean;
  showLongContextBadge: boolean;
  expanded: boolean;
  onToggle: (id: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const detailId = useId();
  const models = modelChain(log.model);
  const subtitle = rowSubtitleModel(log, showUpstreamResponseModel, t);
  const refund = refundBadge(log);
  const tokensInfo = rowTokensLine(log, t, locale);
  const speed = rowSpeedLine(log, showCacheRate, t, locale);
  const rejected = contentRejected(log);

  return (
    <li className="lk-row flex flex-col gap-2 px-3 py-2">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? detailId : undefined}
        onClick={() => onToggle(log.id)}
        className="grid w-full grid-cols-[minmax(0,1fr)_auto_16px] items-center gap-x-3 gap-y-1.5 text-start md:grid-cols-[minmax(0,1.6fr)_minmax(0,1.1fr)_minmax(88px,auto)_minmax(0,auto)_16px] md:gap-x-4 md:gap-y-1"
      >
        <span className="flex min-w-0 flex-col">
          <span
            title={log.model}
            className="truncate text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]"
          >
            {models.join(" → ") || "—"}
          </span>
          {subtitle && (
            <span
              title={subtitle.title}
              className="truncate text-[11.5px] leading-4 text-[var(--lk-ink-3)]"
            >
              {subtitle.text}
            </span>
          )}
          <span className="truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
            {[
              formatDateTime(log.createdAt, locale),
              log.apiKeyName ?? t("luchikey.usage.records.noKey"),
            ].join(" · ")}
          </span>
        </span>
        <span className="lk-num col-start-1 row-start-2 flex min-w-0 flex-col text-[12px] leading-4 text-[var(--lk-ink-2)] md:col-auto md:row-auto">
          <span title={tokensInfo.title} className="truncate">
            {tokensInfo.text}
          </span>
          <span title={speed} className="truncate text-[var(--lk-ink-3)]">
            {speed}
          </span>
        </span>
        <span className="lk-num col-start-2 row-start-1 text-end text-[13px] font-extrabold text-[var(--lk-ink-1)] md:col-auto md:row-auto">
          {formatCost(netCost(log), ROW_COST_DIGITS, locale)}
        </span>
        <span className="col-start-2 row-start-2 flex min-w-0 max-w-[160px] flex-wrap justify-end gap-1 md:col-auto md:row-auto md:max-w-[180px]">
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
          {log.nativeCompaction && (
            <StatusPill
              tone="off"
              size="sm"
              title={t("luchikey.usageDetail.compactionTitle")}
            >
              {t("luchikey.usageDetail.compaction")}
            </StatusPill>
          )}
          {rejected && (
            <StatusPill
              tone="warn"
              size="sm"
              title={t("luchikey.usageDetail.image.sources.content_rejected")}
            >
              {t("luchikey.usageDetail.image.rejected")}
            </StatusPill>
          )}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "lk-icon col-start-3 row-span-2 row-start-1 h-4 w-4 shrink-0 text-[var(--lk-ink-icon)] motion-safe:transition-transform md:col-auto md:row-auto md:row-span-1",
            expanded && "rotate-180",
          )}
        />
      </button>
      {expanded && <UsageLogDetail log={log} id={detailId} />}
    </li>
  );
});
