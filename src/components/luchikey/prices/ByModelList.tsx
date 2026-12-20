import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight } from "lucide-react";
import { StatusPill } from "@/components/luchikey/kit";
import type {
  PricingCurrency,
  PricingGroup,
  PricingModel,
  RelayGroupRates,
} from "@/lib/api/relayPricing";
import {
  formatMultiplier,
  formatSiteCnyAmount,
  primaryComparisonCost,
  resolveEffectiveRates,
} from "@/lib/luchikey/modelPrice";
import { billingRateFor, resolveMediaTiers } from "@/lib/luchikey/priceTiers";
import { CopyModelButton } from "./PriceFilters";
import { GroupPerformanceStrip } from "./GroupPerformanceStrip";
import { PriceModelRow } from "./PriceModelRow";
import { buildPrimaryLines } from "./priceLines";

interface ModelOption {
  group: PricingGroup;
  model: PricingModel;
  cost: number;
  bindable: boolean;
  showcaseOnly: boolean;
}

interface ByModelListProps {
  groups: readonly PricingGroup[];
  filterFn: (group: PricingGroup, model: PricingModel) => boolean;
  usdToCnyRate: number;
  currencyMeta: PricingCurrency | null;
  groupRates?: RelayGroupRates;
  bindableGroupIds?: ReadonlySet<number>;
  serverTimezone?: string;
  serverUtcOffset?: string;
  performanceEnabled?: boolean;
  copiedModel: string | null;
  onCopyModel: (name: string) => void;
}

export function ByModelList({
  groups,
  filterFn,
  usdToCnyRate,
  currencyMeta,
  groupRates,
  bindableGroupIds,
  serverTimezone,
  serverUtcOffset,
  performanceEnabled = false,
  copiedModel,
  onCopyModel,
}: ByModelListProps) {
  const { t } = useTranslation();
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const rows = useMemo(() => {
    const byModel = new Map<string, { name: string; options: ModelOption[] }>();

    for (const group of groups) {
      const bindable = bindableGroupIds ? bindableGroupIds.has(group.id) : true;
      const showcaseOnly = group.subscriptionType !== "standard" && !bindable;
      for (const model of group.models) {
        if (!filterFn(group, model)) continue;
        const platform = (model.platform || group.platform || "").toLowerCase();
        const key = `${platform}:${model.name.toLowerCase()}`;
        const option: ModelOption = {
          group,
          model,
          cost: primaryComparisonCost(group, model, {
            groupRates,
            serverTimezone,
            serverUtcOffset,
          }),
          bindable,
          showcaseOnly,
        };
        const existing = byModel.get(key);
        if (existing) {
          existing.options.push(option);
        } else {
          byModel.set(key, { name: model.name, options: [option] });
        }
      }
    }

    return Array.from(byModel.entries())
      .map(([key, entry]) => {
        const sorted = [...entry.options].sort((a, b) => {
          if (a.bindable !== b.bindable) return a.bindable ? -1 : 1;
          return a.cost - b.cost;
        });
        return { key, name: entry.name, options: sorted };
      })
      .sort((a, b) => {
        const aInf = !Number.isFinite(a.options[0].cost);
        const bInf = !Number.isFinite(b.options[0].cost);
        if (aInf !== bInf) return aInf ? 1 : -1;
        return a.name.localeCompare(b.name);
      });
  }, [
    groups,
    bindableGroupIds,
    filterFn,
    groupRates,
    serverTimezone,
    serverUtcOffset,
  ]);

  if (rows.length === 0) return null;

  const toggle = (key: string) =>
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));

  return (
    <div className="flex flex-col gap-2.5">
      <p className="m-0 rounded-xl bg-[var(--lk-notice-bg)] px-3.5 py-2 text-[12px] text-[var(--lk-ink-2)]">
        {t("luchikey.pricing.multiGroupTip")}
      </p>
      {rows.map(({ key, name, options }) => {
        const best = options[0];
        const rest = options.slice(1);
        const bp = best.model.pricing;
        const bestRates = resolveEffectiveRates(best.group, best.model, {
          groupRates,
          serverTimezone,
          serverUtcOffset,
        });
        const liveRates = {
          ...bestRates,
          standardRate: bestRates.liveTokenRate,
        };
        const bestEffectiveRate = billingRateFor(
          liveRates,
          bp?.billingMode ?? "token",
        );
        const expanded = Boolean(expandedKeys[key]);
        const fmt = (amount: number) => formatSiteCnyAmount(amount);

        let quickPrice = t("luchikey.pricing.noPrice");
        const mediaTiers = resolveMediaTiers(bp, bestEffectiveRate);
        if (mediaTiers.length > 0 && bp) {
          const cheapest = mediaTiers.reduce((a, b) =>
            b.price < a.price ? b : a,
          );
          const tierKey =
            bp.billingMode === "image"
              ? "luchikey.pricing.imageTierPrice"
              : bp.billingMode === "video"
                ? "luchikey.pricing.videoTierPrice"
                : "luchikey.pricing.requestTierPrice";
          quickPrice = t(tierKey, {
            label: cheapest.label,
            price: fmt(cheapest.price),
          });
        } else if (bp) {
          quickPrice = buildPrimaryLines(best.group, best.model, liveRates, t)
            .lines[0];
        } else if (Number.isFinite(best.cost)) {
          quickPrice = fmt(best.cost);
        }

        return (
          <div key={key} className="lk-row rounded-[20px] px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span
                  title={name}
                  className="truncate font-mono text-[13.5px] font-semibold text-[var(--lk-ink-1)]"
                >
                  {name}
                </span>
                <CopyModelButton
                  copied={copiedModel === name}
                  onCopy={() => onCopyModel(name)}
                />
                {best.showcaseOnly ? (
                  <StatusPill tone="warn">
                    {t("luchikey.pricing.showcaseOnlyTag")}
                  </StatusPill>
                ) : (
                  !best.bindable && (
                    <StatusPill tone="off">
                      {t("luchikey.pricing.exclusiveTag")}
                    </StatusPill>
                  )
                )}
              </div>
              <div className="lk-num flex flex-wrap items-center gap-2 text-[12.5px]">
                <span className="text-[var(--lk-ink-2)]">
                  {t("luchikey.pricing.cheapestLabel", {
                    group: best.group.name,
                    rate: formatMultiplier(bestEffectiveRate),
                  })}
                </span>
                <span className="font-bold text-[var(--lk-ink-1)]">
                  {quickPrice}
                </span>
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => toggle(key)}
                  className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--lk-link)] hover:underline"
                >
                  {expanded ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  {rest.length > 0
                    ? expanded
                      ? t("luchikey.pricing.collapseGroups")
                      : t("luchikey.pricing.otherGroups", { n: rest.length })
                    : expanded
                      ? t("luchikey.pricing.hideDetails")
                      : t("luchikey.pricing.showDetails")}
                </button>
              </div>
            </div>

            {expanded && (
              <div className="mt-2.5 flex flex-col gap-2 border-t border-[var(--lk-line)] pt-2.5">
                {options.map((opt) => (
                  <div
                    key={`${opt.group.id}-${opt.model.platform}-${opt.model.name}`}
                    className="flex flex-col gap-1"
                  >
                    <div className="flex flex-wrap items-center gap-2 text-[12px] font-semibold text-[var(--lk-ink-2)]">
                      <span>{opt.group.name}</span>
                      {opt.showcaseOnly ? (
                        <StatusPill tone="warn">
                          {t("luchikey.pricing.showcaseOnlyTag")}
                        </StatusPill>
                      ) : (
                        !opt.bindable && (
                          <StatusPill tone="off">
                            {t("luchikey.pricing.exclusiveTag")}
                          </StatusPill>
                        )
                      )}
                      {performanceEnabled && (
                        <GroupPerformanceStrip
                          groupId={opt.group.id}
                          platform={opt.model.platform || opt.group.platform}
                          model={opt.model.name}
                          enabled={expanded && performanceEnabled}
                          compact
                        />
                      )}
                    </div>
                    <PriceModelRow
                      group={opt.group}
                      model={opt.model}
                      usdToCnyRate={usdToCnyRate}
                      currencyMeta={currencyMeta}
                      groupRates={groupRates}
                      serverTimezone={serverTimezone}
                      serverUtcOffset={serverUtcOffset}
                      copiedModel={copiedModel}
                      onCopyModel={onCopyModel}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
