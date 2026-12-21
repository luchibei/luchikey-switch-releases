import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import type {
  PricingCurrency,
  PricingGroup,
  PricingModel,
  RelayGroupRates,
} from "@/lib/api/relayPricing";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import {
  formatMultiplier,
  formatSiteAmount,
  primaryComparisonCost,
  resolveEffectiveRates,
  type PriceDisplayCurrency,
} from "@/lib/luchikey/modelPrice";
import { billingRateFor, resolveMediaTiers } from "@/lib/luchikey/priceTiers";
import { CopyModelButton } from "./PriceFilters";
import { GroupPerformanceStrip } from "./GroupPerformanceStrip";
import { PriceModelRow } from "./PriceModelRow";
import { buildPrimaryLines, type PriceTokenUnit } from "./priceLines";
import type { PriceSortOption } from "./pricePrefs";

interface ModelOption {
  group: PricingGroup;
  model: PricingModel;
  cost: number;
  bindable: boolean;
  showcaseOnly: boolean;
}

interface PreparedByModelRow {
  key: string;
  name: string;
  options: ModelOption[];
  best: ModelOption;
  restCount: number;
  bestEffectiveRate: number;
  quickPrice: string;
}

interface ByModelRowProps {
  row: PreparedByModelRow;
  expanded: boolean;
  copied: boolean;
  usdToCnyRate: number;
  currencyMeta: PricingCurrency | null;
  displayCurrency: PriceDisplayCurrency;
  groupRates?: RelayGroupRates;
  serverTimezone?: string;
  serverUtcOffset?: string;
  now?: Date;
  tokenUnit?: PriceTokenUnit;
  performanceEnabled: boolean;
  favorited?: boolean;
  onToggleFavorite?: (name: string) => void;
  onToggle: (key: string) => void;
  onCopyModel: (name: string) => void;
  onCreateKeyForGroup?: (groupId: number) => void;
  onCreateKeyWithModel?: (groupId: number, modelName: string) => void;
}

const ByModelRow = memo(function ByModelRow({
  row,
  expanded,
  copied,
  usdToCnyRate,
  currencyMeta,
  displayCurrency,
  groupRates,
  serverTimezone,
  serverUtcOffset,
  now,
  tokenUnit = "1M",
  performanceEnabled,
  favorited,
  onToggleFavorite,
  onToggle,
  onCopyModel,
  onCreateKeyForGroup,
  onCreateKeyWithModel,
}: ByModelRowProps) {
  const { t, i18n } = useTranslation();
  const { key, name, options, best, restCount, bestEffectiveRate, quickPrice } =
    row;
  const bestGroupDisplay =
    formatLocalizedGroupName(best.group, i18n.language) || best.group.name;

  return (
    <div className="lk-row rounded-[20px] px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            title={name}
            className="truncate font-mono text-[13.5px] font-semibold text-[var(--lk-ink-1)]"
          >
            {name}
          </span>
          <CopyModelButton copied={copied} onCopy={() => onCopyModel(name)} />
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
              group: bestGroupDisplay,
              rate: formatMultiplier(bestEffectiveRate),
            })}
          </span>
          <span className="font-bold text-[var(--lk-ink-1)]">{quickPrice}</span>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => onToggle(key)}
            className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--lk-link)] hover:underline"
          >
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            {restCount > 0
              ? expanded
                ? t("luchikey.pricing.collapseGroups")
                : t("luchikey.pricing.otherGroups", { n: restCount })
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
                <span>
                  {formatLocalizedGroupName(opt.group, i18n.language) ||
                    opt.group.name}
                </span>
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
                {opt.bindable && onCreateKeyForGroup && (
                  <PillButton
                    size="sm"
                    variant="outline"
                    icon={Plus}
                    className="ms-auto"
                    onClick={() => onCreateKeyForGroup(opt.group.id)}
                  >
                    {t("luchikey.pricing.createKeyWithGroup")}
                  </PillButton>
                )}
              </div>
              <PriceModelRow
                group={opt.group}
                model={opt.model}
                usdToCnyRate={usdToCnyRate}
                currencyMeta={currencyMeta}
                displayCurrency={displayCurrency}
                groupRates={groupRates}
                serverTimezone={serverTimezone}
                serverUtcOffset={serverUtcOffset}
                now={now}
                tokenUnit={tokenUnit}
                copiedModel={copied ? name : null}
                onCopyModel={onCopyModel}
                favorited={favorited}
                onToggleFavorite={onToggleFavorite}
                onCreateKeyWithModel={
                  opt.bindable ? onCreateKeyWithModel : undefined
                }
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

interface ByModelListProps {
  groups: readonly PricingGroup[];
  filterFn: (group: PricingGroup, model: PricingModel) => boolean;
  usdToCnyRate: number;
  currencyMeta: PricingCurrency | null;
  displayCurrency?: PriceDisplayCurrency;
  groupRates?: RelayGroupRates;
  bindableGroupIds?: ReadonlySet<number>;
  serverTimezone?: string;
  serverUtcOffset?: string;
  now?: Date;
  tokenUnit?: PriceTokenUnit;
  sortBy?: PriceSortOption;
  performanceEnabled?: boolean;
  favorites?: ReadonlySet<string>;
  onToggleFavorite?: (name: string) => void;
  copiedModel: string | null;
  onCopyModel: (name: string) => void;
  onCreateKeyForGroup?: (groupId: number) => void;
  onCreateKeyWithModel?: (groupId: number, modelName: string) => void;
}

export const ByModelList = memo(function ByModelList({
  groups,
  filterFn,
  usdToCnyRate,
  currencyMeta,
  displayCurrency = "USD",
  groupRates,
  bindableGroupIds,
  serverTimezone,
  serverUtcOffset,
  now,
  tokenUnit = "1M",
  sortBy = "default",
  performanceEnabled = false,
  favorites,
  onToggleFavorite,
  copiedModel,
  onCopyModel,
  onCreateKeyForGroup,
  onCreateKeyWithModel,
}: ByModelListProps) {
  const { t } = useTranslation();
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const rows = useMemo<PreparedByModelRow[]>(() => {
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
            now,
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

    const fmt = (amount: number) =>
      formatSiteAmount(amount, displayCurrency, usdToCnyRate, currencyMeta);

    return Array.from(byModel.entries())
      .map(([key, entry]) => {
        const sorted = [...entry.options].sort((a, b) => {
          if (a.bindable !== b.bindable) return a.bindable ? -1 : 1;
          return a.cost - b.cost;
        });
        const best = sorted[0];
        const bp = best.model.pricing;
        const bestRates = resolveEffectiveRates(best.group, best.model, {
          groupRates,
          serverTimezone,
          serverUtcOffset,
          now,
        });
        const liveRates = {
          ...bestRates,
          standardRate: bestRates.liveTokenRate,
        };
        const bestEffectiveRate = billingRateFor(
          liveRates,
          bp?.billingMode ?? "token",
        );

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
          quickPrice = buildPrimaryLines(
            best.group,
            best.model,
            liveRates,
            t,
            fmt,
            tokenUnit,
          ).lines[0];
        } else if (Number.isFinite(best.cost)) {
          quickPrice = fmt(best.cost);
        }

        return {
          key,
          name: entry.name,
          options: sorted,
          best,
          restCount: sorted.length - 1,
          bestEffectiveRate,
          quickPrice,
        };
      })
      .sort((a, b) => {
        const aFav = favorites?.has(a.name) ? 1 : 0;
        const bFav = favorites?.has(b.name) ? 1 : 0;
        if (aFav !== bFav) return bFav - aFav;
        const aInf = !Number.isFinite(a.best.cost);
        const bInf = !Number.isFinite(b.best.cost);
        if (sortBy === "priceAsc") {
          if (aInf !== bInf) return aInf ? 1 : -1;
          if (a.best.cost !== b.best.cost) return a.best.cost - b.best.cost;
          return a.name.localeCompare(b.name);
        }
        if (sortBy === "priceDesc") {
          if (aInf !== bInf) return aInf ? 1 : -1;
          if (a.best.cost !== b.best.cost) return b.best.cost - a.best.cost;
          return a.name.localeCompare(b.name);
        }
        if (sortBy === "name") {
          return a.name.localeCompare(b.name);
        }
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
    now,
    tokenUnit,
    sortBy,
    favorites,
    displayCurrency,
    currencyMeta,
    usdToCnyRate,
    t,
  ]);

  const toggle = useCallback(
    (key: string) =>
      setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] })),
    [],
  );

  if (rows.length === 0) return null;

  return (
    <div className="flex flex-col gap-2.5">
      <p className="m-0 rounded-xl bg-[var(--lk-notice-bg)] px-3.5 py-2 text-[12px] text-[var(--lk-ink-2)]">
        {t("luchikey.pricing.multiGroupTip")}
      </p>
      {rows.map((row) => (
        <ByModelRow
          key={row.key}
          row={row}
          expanded={Boolean(expandedKeys[row.key])}
          copied={copiedModel === row.name}
          usdToCnyRate={usdToCnyRate}
          currencyMeta={currencyMeta}
          displayCurrency={displayCurrency}
          groupRates={groupRates}
          serverTimezone={serverTimezone}
          serverUtcOffset={serverUtcOffset}
          now={now}
          tokenUnit={tokenUnit}
          performanceEnabled={performanceEnabled}
          favorited={favorites?.has(row.name) ?? false}
          onToggleFavorite={onToggleFavorite}
          onToggle={toggle}
          onCopyModel={onCopyModel}
          onCreateKeyForGroup={onCreateKeyForGroup}
          onCreateKeyWithModel={onCreateKeyWithModel}
        />
      ))}
    </div>
  );
});
