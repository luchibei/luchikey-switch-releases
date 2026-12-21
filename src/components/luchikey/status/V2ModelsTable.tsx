import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Filter, Search } from "lucide-react";
import { StatusPill } from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import type { V2ModelsData } from "@/lib/api/relayStatus";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { cn } from "@/lib/utils";
import {
  QueryShell,
  V2EmptyState,
  type BreakdownQuery,
  type V2EmptyContext,
} from "./V2Breakdowns";
import {
  TONE_FOR_HEALTH,
  formatLatency,
  formatLatencyDetail,
  formatMonitorPercent,
  formatRate,
  formatTps,
  modelDisplayName,
  rangeLabel,
} from "./statusFormat";
import { modelSelectable } from "./v2Filters";
import { healthStateFor } from "./v2Health";

type ModelRow = V2ModelsData["items"][number];

const TH_CLASS = "px-3 py-2 font-semibold";
const SUB_CLASS = "block text-[11px] text-[var(--lk-ink-3)]";

/**
 * 按模型：成功率（附错误率）、首字 P50（附 AVG · P90）、[每秒 Token]、缓存命中率、[RPM]。
 * 吞吐两列只在站点明确允许时出现；行末的筛选按钮把视图切到「按分组」只看这个模型。
 */
export const V2ModelsTable = memo(function V2ModelsTable({
  query,
  ctx,
  showThroughput,
  onlyModel,
  onDrill,
}: {
  query: BreakdownQuery<V2ModelsData>;
  ctx: V2EmptyContext;
  showThroughput: boolean;
  /** 当前已经只筛这一个模型时（platform:model），这行不放下钻按钮 */
  onlyModel: string | null;
  onDrill: (platform: string, model: string) => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  return (
    <QueryShell
      query={query}
      isEmpty={(d) => d.items.length === 0}
      empty={<V2EmptyState ctx={ctx} />}
    >
      {(data) => {
        const filteredItems = needle
          ? data.items.filter((row) => {
              const platformName = formatPlatformName(row.platform, t);
              const modelName = modelDisplayName(t, row.model);
              return (
                row.model.toLowerCase().includes(needle) ||
                row.platform.toLowerCase().includes(needle) ||
                platformName.toLowerCase().includes(needle) ||
                modelName.toLowerCase().includes(needle)
              );
            })
          : data.items;
        return (
          <div className="flex flex-col gap-2">
            <div className="relative max-w-xs">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--lk-ink-3)]"
              />
              <Input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("luchikey.statusV2.models.searchPlaceholder")}
                aria-label={t("luchikey.statusV2.models.searchPlaceholder")}
                className="h-8 rounded-full pl-8 text-[12.5px]"
              />
            </div>
            <div className="lk-row overflow-x-auto rounded-[20px] p-2">
              {filteredItems.length === 0 ? (
                <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
                  {t("luchikey.statusV2.filters.noMatch")}
                </p>
              ) : (
                <table
                  className={cn(
                    "w-full border-collapse text-[12.5px]",
                    showThroughput ? "min-w-[680px]" : "min-w-[560px]",
                  )}
                >
                  <caption className="sr-only">
                    {t("luchikey.statusV2.models.caption", {
                      range: rangeLabel(t, ctx.range),
                    })}
                  </caption>
                  <ModelsHead showThroughput={showThroughput} />
                  <tbody>
                    {filteredItems.map((row) => (
                      <ModelRowView
                        key={`${row.platform}:${row.model}`}
                        row={row}
                        showThroughput={showThroughput}
                        canDrill={
                          modelSelectable(row.model) &&
                          onlyModel !== `${row.platform}:${row.model}`
                        }
                        onDrill={onDrill}
                      />
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        );
      }}
    </QueryShell>
  );
});

function ModelsHead({ showThroughput }: { showThroughput: boolean }) {
  const { t } = useTranslation();
  return (
    <thead>
      <tr className="text-[12px] text-[var(--lk-ink-3)]">
        <th scope="col" className={cn(TH_CLASS, "text-start")}>
          {t("luchikey.status.models.model")}
        </th>
        <th scope="col" className={cn(TH_CLASS, "text-end")}>
          {t("luchikey.status.metrics.successRate")}
        </th>
        <th scope="col" className={cn(TH_CLASS, "text-end")}>
          {t("luchikey.status.metrics.ttftP50")}
        </th>
        {showThroughput && (
          <th
            scope="col"
            className={cn(TH_CLASS, "text-end")}
            title={t("luchikey.statusV2.kpi.tpsHint")}
          >
            {t("luchikey.statusV2.kpi.tps")}
          </th>
        )}
        <th scope="col" className={cn(TH_CLASS, "text-end")}>
          {t("luchikey.status.metrics.cacheRate")}
        </th>
        {showThroughput && (
          <th
            scope="col"
            className={cn(TH_CLASS, "text-end")}
            title={t("luchikey.statusV2.kpi.rpmHint")}
          >
            {t("luchikey.statusV2.kpi.rpm")}
          </th>
        )}
        <th scope="col" className="w-10 px-1 py-2">
          <span className="sr-only">
            {t("luchikey.statusV2.models.actions")}
          </span>
        </th>
      </tr>
    </thead>
  );
}

const ModelRowView = memo(function ModelRowView({
  row,
  showThroughput,
  canDrill,
  onDrill,
}: {
  row: ModelRow;
  showThroughput: boolean;
  canDrill: boolean;
  onDrill: (platform: string, model: string) => void;
}) {
  const { t } = useTranslation();
  const m = row.metrics;
  const has = m.hasSamples;
  const name = modelDisplayName(t, row.model);
  const state = healthStateFor(row.health, m, "overall");
  const p50 = m.ttft?.p50Ms ?? null;
  const latencySub =
    p50 === null
      ? ""
      : formatLatencyDetail(m.ttft?.avgMs, null, m.ttft?.p90Ms, m.ttft?.p95Ms);
  return (
    <tr className="border-t border-[var(--lk-line)] hover:bg-[var(--lk-fill)]">
      <th
        scope="row"
        className="max-w-[360px] px-3 py-2 text-start font-normal"
      >
        <span className="flex min-w-0 items-center gap-2">
          <StatusPill tone="off" dot={false} size="sm">
            {formatPlatformName(row.platform, t)}
          </StatusPill>
          <span
            title={row.model}
            className="truncate font-semibold text-[var(--lk-ink-1)]"
          >
            {name}
          </span>
          <StatusPill
            tone={TONE_FOR_HEALTH[state]}
            size="sm"
            className="shrink-0"
          >
            {t(`luchikey.statusV2.health.${state}`)}
          </StatusPill>
        </span>
      </th>
      <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-1)]">
        {has ? formatMonitorPercent(1 - m.errorRate) : "—"}
        {has && (
          <span className={SUB_CLASS}>
            {t("luchikey.status.metrics.errorRateValue", {
              value: formatMonitorPercent(m.errorRate),
            })}
          </span>
        )}
      </td>
      <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-2)]">
        {formatLatency(p50)}
        {latencySub && <span className={SUB_CLASS}>{latencySub}</span>}
      </td>
      {showThroughput && (
        <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-2)]">
          {has ? formatTps(m.tpm) : "—"}
        </td>
      )}
      <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-2)]">
        {has ? formatMonitorPercent(m.cacheRate) : "—"}
      </td>
      {showThroughput && (
        <td className="lk-num px-3 py-2 text-end text-[var(--lk-ink-2)]">
          {has ? formatRate(m.rpm) : "—"}
        </td>
      )}
      <td className="px-1 py-2 text-center">
        {canDrill && (
          <button
            type="button"
            aria-label={t("luchikey.statusV2.models.drill", { model: name })}
            title={t("luchikey.statusV2.models.drill", { model: name })}
            onClick={() => onDrill(row.platform, row.model)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
          >
            <Filter aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        )}
      </td>
    </tr>
  );
});
