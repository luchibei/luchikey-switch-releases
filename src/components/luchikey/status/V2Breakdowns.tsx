import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RotateCw } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import type {
  V2ErrorsData,
  V2ModelsData,
  V2MonitorRange,
} from "@/lib/api/relayStatus";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import {
  TONE_FOR_HEALTH,
  formatLatency,
  formatRatio,
  rangeLabel,
} from "./statusFormat";

/** 网关的错误类别（其余的一律算「其他」） */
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

interface BreakdownQuery<T> {
  data?: T;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  isPlaceholderData: boolean;
  error: unknown;
  refetch: () => unknown;
}

/** 加载中、出错、空的共用外壳 */
function QueryShell<T>({
  query,
  range,
  isEmpty,
  children,
}: {
  query: BreakdownQuery<T>;
  range: V2MonitorRange;
  isEmpty: (data: T) => boolean;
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
      <div className="lk-row flex flex-wrap items-center justify-between gap-3 rounded-[20px] p-4 text-[13px] text-[var(--lk-ink-1)]">
        <span>
          {t("luchikey.status.errors.loadFailed", {
            error: relayErrorMessage(t, query.error),
          })}
        </span>
        <PillButton
          size="sm"
          variant="outline"
          icon={RotateCw}
          loading={query.isFetching}
          onClick={() => void query.refetch()}
        >
          {t("luchikey.status.retry")}
        </PillButton>
      </div>
    );
  }
  if (!query.data || isEmpty(query.data)) {
    return (
      <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
        {t("luchikey.status.range.samplesEmpty", {
          range: rangeLabel(t, range),
        })}
      </p>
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
      {children(query.data)}
    </div>
  );
}

/** 按模型：成功率、首字 P50 / P95、缓存命中率 */
export function V2ModelsTable({
  query,
  range,
}: {
  query: BreakdownQuery<V2ModelsData>;
  range: V2MonitorRange;
}) {
  const { t } = useTranslation();
  return (
    <QueryShell
      query={query}
      range={range}
      isEmpty={(d) => d.items.length === 0}
    >
      {(data) => (
        <div className="lk-row overflow-x-auto rounded-[20px] p-2">
          <table className="w-full min-w-[520px] border-collapse text-[12.5px]">
            <caption className="sr-only">
              {t("luchikey.status.models.caption", {
                range: rangeLabel(t, range),
              })}
            </caption>
            <thead>
              <tr className="text-start text-[12px] text-[var(--lk-ink-3)]">
                <th scope="col" className="px-3 py-2 text-start font-semibold">
                  {t("luchikey.status.models.model")}
                </th>
                <th scope="col" className="px-3 py-2 text-end font-semibold">
                  {t("luchikey.status.metrics.successRate")}
                </th>
                <th scope="col" className="px-3 py-2 text-end font-semibold">
                  {t("luchikey.status.metrics.ttftP50")}
                </th>
                <th scope="col" className="px-3 py-2 text-end font-semibold">
                  {t("luchikey.status.metrics.cacheRate")}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((row) => (
                <tr
                  key={`${row.platform}:${row.model}`}
                  className="border-t border-[var(--lk-line)]"
                >
                  <th scope="row" className="px-3 py-2 text-start font-normal">
                    <span className="flex min-w-0 items-center gap-2">
                      <StatusPill
                        tone={TONE_FOR_HEALTH[row.health.health]}
                        size="sm"
                      >
                        {formatPlatformName(row.platform, t)}
                      </StatusPill>
                      <span
                        title={row.model}
                        className="truncate font-semibold text-[var(--lk-ink-1)]"
                      >
                        {row.model === "__other__"
                          ? t("luchikey.status.models.other")
                          : row.model}
                      </span>
                    </span>
                  </th>
                  <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-1)]">
                    {row.metrics.hasSamples
                      ? formatRatio(1 - row.metrics.errorRate)
                      : "—"}
                  </td>
                  <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-2)]">
                    {formatLatency(row.metrics.ttft?.p50Ms)}
                  </td>
                  <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-2)]">
                    {row.metrics.hasSamples
                      ? formatRatio(row.metrics.cacheRate)
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </QueryShell>
  );
}

/** 错误类别分布：比例条；站点设为「忽略」的类别变淡 */
export function V2ErrorsList({
  query,
  range,
}: {
  query: BreakdownQuery<V2ErrorsData>;
  range: V2MonitorRange;
}) {
  const { t } = useTranslation();
  return (
    <QueryShell
      query={query}
      range={range}
      isEmpty={(d) => d.items.length === 0}
    >
      {(data) => (
        <ul className="lk-row m-0 flex list-none flex-col gap-2.5 rounded-[20px] p-4">
          {data.items.map((row) => {
            const key = ERROR_CATEGORIES.has(row.category)
              ? row.category
              : "other";
            const label = t(`luchikey.status.errorCategory.${key}`);
            const width = Math.min(100, Math.max(2, row.rate * 100));
            return (
              <li
                key={row.category}
                className={cn(
                  "grid grid-cols-[minmax(96px,180px)_1fr_56px] items-center gap-3 text-[12.5px]",
                  row.ignored && "opacity-60",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5 text-[var(--lk-ink-1)]">
                  <span className="truncate" title={label}>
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
                  aria-valuenow={Math.round(row.rate * 1000) / 10}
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
                  {formatRatio(row.rate)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </QueryShell>
  );
}
