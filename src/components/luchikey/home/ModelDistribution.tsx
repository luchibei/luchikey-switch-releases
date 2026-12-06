import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  PillButton,
  SegmentedSwitch,
  type SegmentedOption,
} from "@/components/luchikey/kit";
import { usageApi, type UsageShare } from "@/lib/api/relayUsage";
import { formatCount } from "@/lib/luchikey/format";
import { useRelaySignedIn } from "../account/queries";
import { formatSpend } from "./homeFormat";

type ModelRange = "7d" | "30d";
const TOP_LIMIT = 5;

function isoDateOffset(daysAgo: number): string {
  const date = new Date(Date.now() - daysAgo * 86_400_000);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function sortModels(models: readonly UsageShare[]): UsageShare[] {
  return [...models].sort((a, b) => {
    if (b.actualCost !== a.actualCost) return b.actualCost - a.actualCost;
    return b.requests - a.requests;
  });
}

/**
 * 首页「用量概览」内的模型消耗分布（usage.dashboardModels）。
 * 支持 7 天 / 30 天切换；旧网关 404 或无数据时自动隐藏，不破坏既有布局。
 */
export function ModelDistribution() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const signedIn = useRelaySignedIn();
  const [range, setRange] = useState<ModelRange>("7d");
  const [expanded, setExpanded] = useState(false);

  const params = useMemo(() => {
    const days = range === "30d" ? 29 : 6;
    return {
      startDate: isoDateOffset(days),
      endDate: isoDateOffset(0),
      timezone: localTimezone(),
    };
  }, [range]);

  const query = useQuery({
    queryKey: ["luchikey-relay", "dashboard-models", range],
    queryFn: () =>
      typeof usageApi.dashboardModels === "function"
        ? usageApi.dashboardModels(params)
        : Promise.resolve([]),
    enabled: signedIn,
    staleTime: 60_000,
    retry: false,
  });

  const sorted = useMemo(
    () => (query.data ? sortModels(query.data) : []),
    [query.data],
  );
  if (query.isError || sorted.length === 0) return null;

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
      <div className="lk-panel flex flex-col gap-2.5 px-4 py-3">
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
                      count: formatCount(
                        item.requests,
                        locale,
                      ) as unknown as number,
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
                      width: `${Math.max(2, Math.min(100, ratio * 100))}%`,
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
      </div>
    </div>
  );
}
