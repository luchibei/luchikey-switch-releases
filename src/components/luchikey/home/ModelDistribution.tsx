import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import {
  PillButton,
  SegmentedSwitch,
  type SegmentedOption,
} from "@/components/luchikey/kit";
import { isRelayError } from "@/lib/api/relayAccount";
import { usageApi, type UsageShare } from "@/lib/api/relayUsage";
import { formatCount } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { localTimezone, spanFor } from "@/lib/luchikey/usageRange";
import { useRelaySignedIn } from "../account/queries";
import { formatSpend } from "./homeFormat";
import { useRollingDayKey } from "./useRecentUsage";

type ModelRange = "7d" | "30d";
const TOP_LIMIT = 5;

function sortModels(models: readonly UsageShare[]): UsageShare[] {
  return [...models].sort((a, b) => {
    if (b.actualCost !== a.actualCost) return b.actualCost - a.actualCost;
    return b.requests - a.requests;
  });
}

function isNotFoundError(error: unknown): boolean {
  if (isRelayError(error) && error.kind === "notFound") return true;
  if (error && typeof error === "object") {
    const rec = error as { kind?: unknown; status?: unknown };
    return rec.kind === "notFound" || rec.status === 404;
  }
  return false;
}

/**
 * 首页「用量概览」内的模型消耗分布（usage.dashboardModels）。
 * 支持 7 天 / 30 天切换；旧网关 404 时隐藏，其余情况保留标题与时间范围切换，避免切换/空态卸载。
 */
export function ModelDistribution() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const signedIn = useRelaySignedIn();
  const [range, setRange] = useState<ModelRange>("7d");
  const [expanded, setExpanded] = useState(false);
  const dayKey = useRollingDayKey();

  const params = useMemo(() => {
    void dayKey;
    return {
      ...spanFor(range, new Date()),
      timezone: localTimezone(),
    };
  }, [range, dayKey]);

  const query = useQuery({
    queryKey: [
      "luchikey-relay",
      "dashboard-models",
      range,
      params.startDate,
      params.endDate,
      params.timezone,
    ],
    queryFn: () =>
      typeof usageApi.dashboardModels === "function"
        ? usageApi.dashboardModels(params)
        : Promise.resolve([]),
    enabled: signedIn,
    staleTime: 60_000,
    retry: false,
    placeholderData: keepPreviousData,
  });

  const sorted = useMemo(
    () => (query.data ? sortModels(query.data) : []),
    [query.data],
  );

  if (!signedIn) return null;
  if (query.isError && isNotFoundError(query.error)) return null;
  if (query.isPending && !query.data) return null;

  const totalCost = sorted.reduce(
    (sum, m) => sum + Math.max(0, m.actualCost),
    0,
  );
  const totalReqs = sorted.reduce((sum, m) => sum + Math.max(0, m.requests), 0);
  const useCost = totalCost > 0;
  const denominator = useCost ? totalCost : totalReqs;

  const shown = expanded ? sorted : sorted.slice(0, TOP_LIMIT);
  const rangeOptions: readonly SegmentedOption<ModelRange>[] = [
    { value: "7d", label: t("luchikey.usageCharts.models.range7d") },
    { value: "30d", label: t("luchikey.usageCharts.models.range30d") },
  ];

  return (
    <div className="mt-3.5" data-testid="lk-home-model-distribution">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
        <h3 className="m-0 text-[13.5px] font-extrabold leading-[18px] text-[var(--lk-ink-1)]">
          {t("luchikey.usageCharts.models.title")}
        </h3>
        <SegmentedSwitch
          options={rangeOptions}
          value={range}
          onChange={(next) => {
            setRange(next);
            setExpanded(false);
          }}
          ariaLabel={t("luchikey.usageCharts.models.rangeLabel")}
        />
      </div>
      <div
        className={`lk-panel flex flex-col gap-2.5 px-4 py-3 ${
          query.isPlaceholderData && query.isFetching ? "opacity-70" : ""
        }`}
      >
        {query.isError ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[var(--lk-ink-2)]">
            <span className="min-w-0 flex-1">
              {relayErrorMessage(t, query.error) ||
                t("luchikey.usageCharts.models.loadError", {
                  defaultValue: "模型消耗分布加载失败",
                })}
            </span>
            <PillButton
              size="sm"
              variant="outline"
              icon={RotateCw}
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {t("luchikey.home.retry")}
            </PillButton>
          </div>
        ) : sorted.length === 0 ? (
          <p className="m-0 py-1 text-[12.5px] text-[var(--lk-ink-3)]">
            {t("luchikey.usageCharts.models.empty", {
              defaultValue: "所选时间范围内暂无模型使用记录",
            })}
          </p>
        ) : (
          <>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {shown.map((item) => {
                const metric = useCost
                  ? Math.max(0, item.actualCost)
                  : Math.max(0, item.requests);
                const ratio = denominator > 0 ? metric / denominator : 0;
                const percent = Math.round(ratio * 1000) / 10;
                return (
                  <li key={item.name} className="flex flex-col gap-1">
                    <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
                      <span
                        title={item.name}
                        className="min-w-0 truncate font-semibold text-[var(--lk-ink-1)]"
                      >
                        {item.name}
                      </span>
                      <span className="lk-num shrink-0 text-[12px] text-[var(--lk-ink-2)]">
                        <span className="font-bold text-[var(--lk-ink-1)]">
                          {formatSpend(item.actualCost, locale)}
                        </span>
                        {" · "}
                        {t("luchikey.usageCharts.models.requests", {
                          count: item.requests,
                          formatted: formatCount(item.requests, locale),
                        })}
                        {" · "}
                        {t("luchikey.usageCharts.models.share", { percent })}
                      </span>
                    </div>
                    <div
                      aria-hidden="true"
                      className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--lk-fill)]"
                    >
                      <div
                        className="h-full rounded-full bg-[var(--lk-link)]"
                        style={{
                          width: `${
                            ratio > 0
                              ? Math.max(2, Math.min(100, ratio * 100))
                              : 0
                          }%`,
                        }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
            {sorted.length > TOP_LIMIT && (
              <div>
                <PillButton
                  size="sm"
                  variant="link"
                  onClick={() => setExpanded((prev) => !prev)}
                >
                  {expanded
                    ? t("luchikey.usageCharts.breakdown.collapse")
                    : t("luchikey.usageCharts.breakdown.showAll", {
                        count: sorted.length,
                      })}
                </PillButton>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
