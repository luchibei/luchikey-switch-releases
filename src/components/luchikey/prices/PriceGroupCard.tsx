import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import type {
  PricingCurrency,
  PricingGroup,
  PricingModel,
  RelayGroupRates,
} from "@/lib/api/relayPricing";
import {
  formatMultiplier,
  resolveBaseRate,
  resolvePeakMultiplier,
  type PriceDisplayCurrency,
} from "@/lib/luchikey/modelPrice";
import { PriceModelRow } from "./PriceModelRow";

interface PriceGroupCardProps {
  group: PricingGroup;
  models: readonly PricingModel[];
  currency: PriceDisplayCurrency;
  usdToCnyRate: number;
  currencyMeta: PricingCurrency | null;
  groupRates?: RelayGroupRates;
  bindableGroupIds?: ReadonlySet<number>;
  serverTimezone?: string;
  serverUtcOffset?: string;
  defaultExpanded?: boolean;
  copiedModel: string | null;
  onCopyModel: (name: string) => void;
  onCreateKeyForGroup?: (groupId: number) => void;
}

export function PriceGroupCard({
  group,
  models,
  currency,
  usdToCnyRate,
  currencyMeta,
  groupRates,
  bindableGroupIds,
  serverTimezone,
  serverUtcOffset,
  defaultExpanded = true,
  copiedModel,
  onCopyModel,
  onCreateKeyForGroup,
}: PriceGroupCardProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(defaultExpanded);

  const baseRate = resolveBaseRate(group, groupRates);
  const personalOverride = groupRates?.[group.id] ?? group.userRateMultiplier;
  const hasPersonalDiff =
    personalOverride !== null &&
    personalOverride !== undefined &&
    Number.isFinite(personalOverride) &&
    personalOverride !== group.rateMultiplier;

  const isSubscription = group.subscriptionType !== "standard";
  const bindable = bindableGroupIds ? bindableGroupIds.has(group.id) : true;
  const showcaseOnly = isSubscription && !bindable;

  const peak = resolvePeakMultiplier(group, serverTimezone, serverUtcOffset);
  const peakValid =
    isSubscription &&
    group.peakRateEnabled &&
    group.peakStart &&
    group.peakEnd &&
    group.peakStart < group.peakEnd;

  return (
    <section
      data-testid={`lk-price-group-${group.id}`}
      className="lk-row rounded-[22px] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="inline-flex items-center gap-1.5 text-left text-[15px] font-bold text-[var(--lk-ink-1)] hover:text-[var(--lk-accent)]"
            >
              {expanded ? (
                <ChevronDown className="h-4 w-4 shrink-0" />
              ) : (
                <ChevronRight className="h-4 w-4 shrink-0" />
              )}
              <span className="truncate">{group.name}</span>
            </button>
            <StatusPill tone="off">{group.platform}</StatusPill>
            {baseRate === 0 ? (
              <StatusPill tone="ok">
                {t("luchikey.pricing.freeRate")}
              </StatusPill>
            ) : (
              <StatusPill tone="info">
                {t("luchikey.pricing.rateBadge", {
                  rate: formatMultiplier(baseRate),
                })}
                {hasPersonalDiff && (
                  <span className="ml-1 line-through opacity-70">
                    {formatMultiplier(group.rateMultiplier)}×
                  </span>
                )}
              </StatusPill>
            )}
            {isSubscription && (
              <StatusPill tone={showcaseOnly ? "warn" : "cyan"}>
                {showcaseOnly
                  ? t("luchikey.pricing.showcaseOnlyTag")
                  : t("luchikey.pricing.subscriptionGroupTag")}
              </StatusPill>
            )}
            {group.isExclusive && (
              <StatusPill tone="info">
                {t("luchikey.pricing.exclusiveTag")}
              </StatusPill>
            )}
            {peakValid && (
              <StatusPill tone={peak.active ? "warn" : "off"}>
                {peak.active ? t("luchikey.pricing.peakActiveNow") : ""}
                {t("luchikey.pricing.peakWindowBadge", {
                  start: group.peakStart,
                  end: group.peakEnd,
                  multiplier: formatMultiplier(group.peakRateMultiplier),
                })}
              </StatusPill>
            )}
          </div>
          {group.description && (
            <p className="mt-1 text-[12px] leading-4 text-[var(--lk-ink-3)]">
              {group.description}
            </p>
          )}
          {peakValid && (
            <p className="mt-1 text-[11.5px] text-[var(--lk-ink-3)]">
              {t("luchikey.pricing.peakDeferredNote", {
                start: group.peakStart,
                end: group.peakEnd,
                multiplier: formatMultiplier(group.peakRateMultiplier),
              })}
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="text-[12px] text-[var(--lk-ink-3)]">
            {t("luchikey.pricing.modelsCount", { n: models.length })}
          </span>
          {!showcaseOnly && onCreateKeyForGroup && (
            <PillButton
              size="sm"
              variant="outline"
              onClick={() => onCreateKeyForGroup(group.id)}
            >
              <Plus className="h-3.5 w-3.5" />
              {t("luchikey.pricing.createKeyWithGroup")}
            </PillButton>
          )}
        </div>
      </div>

      {expanded && (
        <div className="mt-3 flex flex-col gap-2">
          {models.map((model) => (
            <PriceModelRow
              key={`${group.id}-${model.platform}-${model.name}`}
              group={group}
              model={model}
              currency={currency}
              usdToCnyRate={usdToCnyRate}
              currencyMeta={currencyMeta}
              groupRates={groupRates}
              serverTimezone={serverTimezone}
              serverUtcOffset={serverUtcOffset}
              copiedModel={copiedModel}
              onCopyModel={onCopyModel}
            />
          ))}
        </div>
      )}
    </section>
  );
}
