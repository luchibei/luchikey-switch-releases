import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw, RotateCw } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import type { V2ErrorsData, V2MonitorRange } from "@/lib/api/relayStatus";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { formatMonitorPercent, rangeLabel } from "./statusFormat";

/** 网关已知的错误类别（有译名）；其余原样显示网关给的类别名 */
const ERROR_CATEGORIES = new Set([
  "content_policy",
  "authentication",
  "context_limit",
  "invalid_request",
  "model_unsupported",
  "group_access",
  "quota_or_balance",
  "account_pool_unavailable",
  "rate_or_capacity",
  "timeout",
  "transport_or_stream",
  "upstream_forbidden",
  "not_found",
  "client_cancelled",
  "upstream_5xx",
  "internal",
  "other",
]);

export interface BreakdownQuery<T> {
  data?: T;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  isPlaceholderData: boolean;
  error: unknown;
  refetch: () => unknown;
}

/** 空态要看的上下文：有没有筛选、是不是在回填历史数据 */
export interface V2EmptyContext {
  range: V2MonitorRange;
  filtered: boolean;
  bootstrapping: boolean;
  onReset: () => void;
}

/** 没数据时说清楚为什么：回填中 / 筛选太窄 / 样本不足 */
export function V2EmptyState({ ctx }: { ctx: V2EmptyContext }) {
  const { t } = useTranslation();
  if (ctx.bootstrapping) {
    return (
      <EmptyBox
        title={t("luchikey.statusV2.bootstrap.title")}
        hint={t("luchikey.statusV2.bootstrap.body")}
      />
    );
  }
  if (ctx.filtered) {
    return (
      <EmptyBox
        title={t("luchikey.statusV2.empty.filteredTitle")}
        hint={t("luchikey.statusV2.empty.filteredHint")}
      >
        <PillButton
          size="sm"
          variant="muted"
          icon={RotateCcw}
          onClick={ctx.onReset}
        >
          {t("luchikey.statusV2.filters.reset")}
        </PillButton>
      </EmptyBox>
    );
  }
  return (
    <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
      {t("luchikey.status.range.samplesEmpty", {
        range: rangeLabel(t, ctx.range),
      })}
    </p>
  );
}

function EmptyBox({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-4 py-6 text-center">
      <p className="m-0 text-[13.5px] font-bold text-[var(--lk-ink-1)]">
        {title}
      </p>
      <p className="m-0 max-w-[520px] text-[12.5px] text-[var(--lk-ink-3)]">
        {hint}
      </p>
      {children && <div className="mt-1.5">{children}</div>}
    </div>
  );
}

/** 读取失败：一行原因加「重试」 */
export function V2LoadError({
  error,
  retrying,
  onRetry,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="lk-row flex flex-wrap items-center justify-between gap-3 rounded-[20px] p-4 text-[13px] text-[var(--lk-ink-1)]">
      <span>
        {t("luchikey.status.errors.loadFailed", {
          error: relayErrorMessage(t, error),
        })}
      </span>
      <PillButton
        size="sm"
        variant="outline"
        icon={RotateCw}
        loading={retrying}
        onClick={onRetry}
      >
        {t("luchikey.status.retry")}
      </PillButton>
    </div>
  );
}

/** 加载中、出错、空的共用外壳 */
export function QueryShell<T>({
  query,
  isEmpty,
  empty,
  children,
}: {
  query: BreakdownQuery<T>;
  isEmpty: (data: T) => boolean;
  /** 没数据时显示的内容 */
  empty: ReactNode;
  children: (data: T) => ReactNode;
}) {
  const { t } = useTranslation();
  if (query.isLoading) {
    return (
      <div
        role="status"
        aria-label={t("luchikey.status.loadingDetail")}
        className="lk-row h-24 rounded-[20px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
      />
    );
  }
  if (query.isError && !query.data) {
    return (
      <V2LoadError
        error={query.error}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return (
    <div
      aria-busy={query.isPlaceholderData}
      className={cn(
        "motion-safe:transition-opacity",
        query.isPlaceholderData && "opacity-60",
      )}
    >
      {!query.data || isEmpty(query.data) ? empty : children(query.data)}
    </div>
  );
}

/**
 * 错误类别分布：比例条（最窄 2%），站点设为「忽略」的类别变淡；未知类别原样显示。
 * `hasSamples`：同一组筛选下的汇总里这段时间有没有请求（没错误和没样本要分开说）。
 * 汇总和错误分布用的是同一组已生效的筛选，所以有筛选时有样本、没错误也说「没有出错的请求」；
 * 汇总还是上一组筛选的占位数据时由调用方传 undefined，不下结论。
 */
export function V2ErrorsList({
  query,
  ctx,
  hasSamples,
}: {
  query: BreakdownQuery<V2ErrorsData>;
  ctx: V2EmptyContext;
  hasSamples: boolean | undefined;
}) {
  const { t } = useTranslation();
  const noErrors = hasSamples === true && !ctx.bootstrapping;
  return (
    <QueryShell
      query={query}
      isEmpty={(d) => d.items.length === 0}
      empty={
        noErrors ? (
          <div className="flex justify-center py-6">
            <StatusPill tone="ok">
              {t("luchikey.statusV2.errors.none", {
                range: rangeLabel(t, ctx.range),
              })}
            </StatusPill>
          </div>
        ) : (
          <V2EmptyState ctx={ctx} />
        )
      }
    >
      {(data) => (
        <div className="lk-row flex flex-col gap-3 rounded-[20px] p-4">
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {data.items.map((row) => (
              <ErrorRow key={row.category} row={row} />
            ))}
          </ul>
          <ErrorNotes ignored={data.items.some((row) => row.ignored)} />
        </div>
      )}
    </QueryShell>
  );
}

function ErrorRow({ row }: { row: V2ErrorsData["items"][number] }) {
  const { t } = useTranslation();
  const known = ERROR_CATEGORIES.has(row.category);
  const label = known
    ? t(`luchikey.status.errorCategory.${row.category}`)
    : row.category;
  const width = Math.min(100, Math.max(2, row.rate * 100));
  return (
    <li className="grid grid-cols-[minmax(96px,180px)_1fr_60px] items-center gap-3 text-[12.5px]">
      <span className="flex min-w-0 items-center gap-1.5 text-[var(--lk-ink-1)]">
        <span
          className={cn(
            "truncate",
            !known && "font-mono text-[12px]",
            row.ignored && "line-through text-[var(--lk-ink-2)]",
          )}
          title={row.category}
        >
          {label}
        </span>
        {row.ignored && (
          <StatusPill tone="off" size="sm">
            {t("luchikey.status.errorsView.ignored")}
          </StatusPill>
        )}
      </span>
      <span
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(row.rate * 10000) / 100}
        className="h-2 overflow-hidden rounded-full bg-[var(--lk-fill)]"
      >
        <span
          className={cn(
            "block h-full rounded-full",
            row.ignored
              ? "bg-[var(--lk-ink-3)]"
              : "bg-[var(--lk-status-exhausted-fg)]",
          )}
          style={{ width: `${width}%` }}
        />
      </span>
      <span className="lk-num text-end text-[var(--lk-ink-2)]">
        {formatMonitorPercent(row.rate)}
      </span>
    </li>
  );
}

function ErrorNotes({ ignored }: { ignored: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-0.5 text-[12px] text-[var(--lk-ink-3)]">
      <p className="m-0">{t("luchikey.statusV2.errors.note")}</p>
      {ignored && (
        <p className="m-0">{t("luchikey.statusV2.errors.ignoredNote")}</p>
      )}
    </div>
  );
}
