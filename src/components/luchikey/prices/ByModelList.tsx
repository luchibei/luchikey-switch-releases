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
  resolveBaseRate,
} from "@/lib/luchikey/modelPrice";
import { CopyModelButton } from "./PriceFilters";
import { PriceModelRow } from "./PriceModelRow";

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
          cost: primaryComparisonCost(group, model, groupRates),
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
  }, [groups, bindableGroupIds, filterFn, groupRates]);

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
        const bestRate = resolveBaseRate(best.group, groupRates);
        const bp = best.model.pricing;
        const bestEffectiveRate =
          bp?.billingMode === "image" && best.group.imageRateIndependent
            ? Math.max(0, best.group.imageRateMultiplier)
            : bp?.billingMode === "video" && best.group.videoRateIndependent
              ? Math.max(0, best.group.videoRateMultiplier)
              : bestRate;
        const expanded = Boolean(expandedKeys[key]);
        const fmt = (amount: number) => formatSiteCnyAmount(amount);

        let quickPrice = t("luchikey.pricing.noPrice");
        if (bp?.billingMode === "per_request" && bp.perRequestPrice !== null) {
          quickPrice = t("luchikey.pricing.perRequestPrice", {
            price: fmt(bp.perRequestPrice * bestEffectiveRate),
          });
        } else if (bp?.billingMode === "image") {
          if (bp.imageOutputPrice !== null) {
            quickPrice = t("luchikey.pricing.imageOutPrice", {
              price: fmt(bp.imageOutputPrice * bestEffectiveRate),
            });
          } else if (bp.imageInputPrice !== null) {
            quickPrice = t("luchikey.pricing.imageInPrice", {
              price: fmt(bp.imageInputPrice * bestEffectiveRate),
            });
          } else if (bp.perRequestPrice !== null) {
            quickPrice = t("luchikey.pricing.perRequestPrice", {
              price: fmt(bp.perRequestPrice * bestEffectiveRate),
            });
          }
        } else if (bp?.billingMode === "video") {
          if (bp.perRequestPrice !== null) {
            quickPrice = t("luchikey.pricing.videoPrice", {
              price: fmt(bp.perRequestPrice * bestEffectiveRate),
            });
          } else if (bp.outputPrice !== null) {
            quickPrice = t("luchikey.pricing.videoPerM", {
              price: fmt(bp.outputPrice * 1e6 * bestEffectiveRate),
            });
          } else if (bp.inputPrice !== null) {
            quickPrice = t("luchikey.pricing.videoPerM", {
              price: fmt(bp.inputPrice * 1e6 * bestEffectiveRate),
            });
          }
        } else if (bp?.billingMode === "token") {
          if (bp.inputPrice !== null) {
            quickPrice = t("luchikey.pricing.inputPerM", {
              price: fmt(bp.inputPrice * 1e6 * bestEffectiveRate),
            });
          } else if (bp.outputPrice !== null) {
            quickPrice = t("luchikey.pricing.outputPerM", {
              price: fmt(bp.outputPrice * 1e6 * bestEffectiveRate),
            });
          }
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
                    <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--lk-ink-2)]">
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
