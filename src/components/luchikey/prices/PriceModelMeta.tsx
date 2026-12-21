import { memo } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ChevronDown, ChevronRight } from "lucide-react";
import { StatusPill } from "@/components/luchikey/kit";
import { HoverTip } from "@/components/ui/hover-tip";
import type {
  ModelPricingDetails,
  PricingCurrency,
  PricingGroup,
  PricingInterval,
  PricingModel,
} from "@/lib/api/relayPricing";
import {
  formatModelAmount,
  formatMultiplier,
  formatSiteAmount,
  resolveIntervalPrices,
  type EffectiveRates,
  type PriceDisplayCurrency,
  type TokenPriceBase,
} from "@/lib/luchikey/modelPrice";
import {
  formatTierLabel,
  formatTimeWindow,
  groupPeakWindow,
  orderedEffortEntries,
  periodRate,
} from "@/lib/luchikey/priceTiers";
import { PriceHintPill } from "./PriceHintPill";
import { PriceTierList, type PriceTierRow } from "./PriceTierList";
import { tokenScaleForUnit, type PriceTokenUnit } from "./priceLines";

function formatUnitLine(
  t: TFunction,
  key: string,
  price: string,
  tokenUnit: PriceTokenUnit,
): string {
  const text = t(key, { price });
  return tokenUnit === "1K" ? text.replace(/\/\s*1M\b/g, "/ 1K") : text;
}

function formatIntervalRowText(
  base: TokenPriceBase,
  interval: PricingInterval,
  rate: number,
  formatAmount: (amount: number) => string,
  t: TFunction,
  tokenUnit: PriceTokenUnit = "1M",
): string {
  const resolved = resolveIntervalPrices(base, interval, rate);
  const divisor = tokenUnit === "1K" ? 1000 : 1;
  return [
    resolved.inputPerMillion !== null
      ? formatUnitLine(
          t,
          "luchikey.pricing.inputPerM",
          formatAmount(resolved.inputPerMillion / divisor),
          tokenUnit,
        )
      : null,
    resolved.outputPerMillion !== null
      ? formatUnitLine(
          t,
          "luchikey.pricing.outputPerM",
          formatAmount(resolved.outputPerMillion / divisor),
          tokenUnit,
        )
      : null,
    resolved.cacheWritePerMillion !== null
      ? formatUnitLine(
          t,
          "luchikey.pricing.cacheWritePerM",
          formatAmount(resolved.cacheWritePerMillion / divisor),
          tokenUnit,
        )
      : null,
    resolved.cacheWrite1hPerMillion !== null
      ? formatUnitLine(
          t,
          "luchikey.pricing.cacheWrite1hPerM",
          formatAmount(resolved.cacheWrite1hPerMillion / divisor),
          tokenUnit,
        )
      : null,
    resolved.cacheWrite12hPerMillion !== null
      ? formatUnitLine(
          t,
          "luchikey.pricing.cacheWrite12hPerM",
          formatAmount(resolved.cacheWrite12hPerMillion / divisor),
          tokenUnit,
        )
      : null,
    resolved.cacheReadPerMillion !== null
      ? formatUnitLine(
          t,
          "luchikey.pricing.cacheReadPerM",
          formatAmount(resolved.cacheReadPerMillion / divisor),
          tokenUnit,
        )
      : null,
    resolved.perRequest !== null
      ? t("luchikey.pricing.perRequestPrice", {
          price: formatAmount(resolved.perRequest),
        })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function buildTierRows(
  base: TokenPriceBase,
  intervals: readonly PricingInterval[],
  rate: number,
  formatAmount: (amount: number) => string,
  t: TFunction,
  tokenUnit: PriceTokenUnit = "1M",
): PriceTierRow[] {
  return intervals
    .slice()
    .sort((a, b) => a.minTokens - b.minTokens)
    .map((iv) => ({
      label: formatTierLabel(iv),
      text: formatIntervalRowText(base, iv, rate, formatAmount, t, tokenUnit),
    }));
}

export const PriceModelMeta = memo(function PriceModelMeta({
  group,
  model,
  pricing,
  official,
  rates,
  intervals,
  officialIntervals,
  intervalsOpen,
  onToggleIntervals,
  officialTiersOpen,
  onToggleOfficialTiers,
  officialDisplayCurrency,
  officialSourceCurrency = "USD",
  currencyMeta,
  displayCurrency = "USD",
  usdToCnyRate,
  serverTimezone,
  tokenUnit = "1M",
  comparisonIsDefault = false,
  comparisonLongContextBasis = null,
}: {
  group: PricingGroup;
  model: PricingModel;
  pricing: ModelPricingDetails | null;
  official: PricingModel["officialPricing"];
  rates: EffectiveRates;
  intervals: readonly PricingInterval[];
  officialIntervals: readonly PricingInterval[];
  intervalsOpen: boolean;
  onToggleIntervals: () => void;
  officialTiersOpen: boolean;
  onToggleOfficialTiers: () => void;
  officialDisplayCurrency: PriceDisplayCurrency;
  officialSourceCurrency?: PriceDisplayCurrency;
  currencyMeta?: PricingCurrency | null;
  displayCurrency?: PriceDisplayCurrency;
  usdToCnyRate: number;
  serverTimezone?: string;
  tokenUnit?: PriceTokenUnit;
  comparisonIsDefault?: boolean;
  comparisonLongContextBasis?: string | null;
}) {
  const { t } = useTranslation();
  const effortEntries = pricing
    ? orderedEffortEntries(pricing.reasoningEffortMultipliers)
    : [];
  const maxReasoningMult =
    pricing?.maxReasoningEffortMultiplier != null &&
    Number.isFinite(pricing.maxReasoningEffortMultiplier) &&
    pricing.maxReasoningEffortMultiplier > 0
      ? pricing.maxReasoningEffortMultiplier
      : null;
  const periods =
    pricing?.billingMode === "token" ? (model.timePricing?.periods ?? []) : [];
  const tz = model.timePricing?.timezone || serverTimezone || "UTC";
  const weekdaysOnly = Boolean(model.timePricing?.weekdaysOnly);
  const peakWindow = groupPeakWindow(group);

  const hasMeta =
    effortEntries.length > 0 ||
    maxReasoningMult !== null ||
    periods.length > 0 ||
    intervals.length > 0 ||
    officialIntervals.length > 1;

  if (!hasMeta) return null;

  const scale = tokenScaleForUnit(tokenUnit);
  const fmtSite = (amount: number) =>
    formatSiteAmount(amount, displayCurrency, usdToCnyRate, currencyMeta);
  const fmtOfficial = (amount: number) =>
    comparisonIsDefault
      ? fmtSite(amount)
      : formatModelAmount(
          amount,
          officialDisplayCurrency,
          usdToCnyRate,
          officialSourceCurrency,
        );

  const tierHintText =
    model.longContextBasis === "marginal"
      ? t("luchikey.pricing.tierHintMarginal")
      : t("luchikey.pricing.tierHint");
  const officialTierHintText =
    comparisonLongContextBasis === "marginal"
      ? t("luchikey.pricing.tierHintMarginal")
      : t("luchikey.pricing.tierHint");

  return (
    <>
      <div className="lk-num mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-[var(--lk-ink-3)]">
        {maxReasoningMult !== null && (
          <PriceHintPill
            hint={t("luchikey.pricing.maxReasoningMultiplierHint", {
              multiplier: formatMultiplier(maxReasoningMult),
            })}
          >
            <StatusPill tone="warn" size="sm" dot={false}>
              {t("luchikey.pricing.maxReasoningMultiplierBadge", {
                multiplier: formatMultiplier(maxReasoningMult),
              })}
            </StatusPill>
          </PriceHintPill>
        )}
        {effortEntries.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {effortEntries.map(([effort, mult]) => {
              const multStr = formatMultiplier(mult);
              return (
                <PriceHintPill
                  key={effort}
                  hint={t("luchikey.pricing.reasoningMultiplierHint", {
                    effort,
                    multiplier: multStr,
                  })}
                >
                  <StatusPill tone="warn" size="sm" dot={false}>
                    {t("luchikey.pricing.reasoningMultiplierBadge", {
                      effort,
                      multiplier: multStr,
                    })}
                  </StatusPill>
                </PriceHintPill>
              );
            })}
          </div>
        )}

        {intervals.length > 0 && (
          <HoverTip content={tierHintText}>
            <button
              type="button"
              aria-expanded={intervalsOpen}
              onClick={onToggleIntervals}
              className="inline-flex items-center gap-1 font-medium text-[var(--lk-link)] hover:underline"
            >
              {intervalsOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              {t("luchikey.pricing.intervalsTitle", { n: intervals.length })}
            </button>
          </HoverTip>
        )}

        {officialIntervals.length > 1 && (
          <HoverTip content={officialTierHintText}>
            <button
              type="button"
              aria-expanded={officialTiersOpen}
              onClick={onToggleOfficialTiers}
              className="inline-flex items-center gap-1 font-medium text-[var(--lk-link)] hover:underline"
            >
              {officialTiersOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              {t(
                comparisonIsDefault
                  ? "luchikey.pricing.defaultTiersTitle"
                  : "luchikey.pricing.officialTiersTitle",
                {
                  n: officialIntervals.length,
                },
              )}
            </button>
          </HoverTip>
        )}
      </div>

      {periods.length > 0 && pricing && (
        <div className="mt-2 flex flex-col gap-1">
          {periods.map((period, idx) => {
            const win = formatTimeWindow(period.startTime, period.endTime);
            const windowLabel = weekdaysOnly
              ? `${t("luchikey.pricing.periodWeekdaysShort")} ${win}`
              : win;
            const multStr = formatMultiplier(period.multiplier);
            const pRate = periodRate(rates.standardRate, period.multiplier);
            let hint = t(
              weekdaysOnly
                ? "luchikey.pricing.timePricingRowHintWeekdays"
                : "luchikey.pricing.timePricingRowHint",
              { timezone: tz },
            );
            if (peakWindow) {
              hint += t("luchikey.pricing.timePricingRowHintPeak", {
                window: peakWindow,
                multiplier: formatMultiplier(group.peakRateMultiplier),
              });
            }
            const priceParts = [
              pricing.inputPrice !== null
                ? formatUnitLine(
                    t,
                    "luchikey.pricing.inputPerM",
                    fmtSite(pricing.inputPrice * scale * pRate),
                    tokenUnit,
                  )
                : null,
              pricing.outputPrice !== null
                ? formatUnitLine(
                    t,
                    "luchikey.pricing.outputPerM",
                    fmtSite(pricing.outputPrice * scale * pRate),
                    tokenUnit,
                  )
                : null,
              pricing.cacheWritePrice !== null
                ? formatUnitLine(
                    t,
                    "luchikey.pricing.cacheWritePerM",
                    fmtSite(pricing.cacheWritePrice * scale * pRate),
                    tokenUnit,
                  )
                : null,
              pricing.cacheWrite1hPrice !== null
                ? formatUnitLine(
                    t,
                    "luchikey.pricing.cacheWrite1hPerM",
                    fmtSite(pricing.cacheWrite1hPrice * scale * pRate),
                    tokenUnit,
                  )
                : null,
              pricing.cacheWrite12hPrice !== null
                ? formatUnitLine(
                    t,
                    "luchikey.pricing.cacheWrite12hPerM",
                    fmtSite(pricing.cacheWrite12hPrice * scale * pRate),
                    tokenUnit,
                  )
                : null,
              pricing.cacheReadPrice !== null
                ? formatUnitLine(
                    t,
                    "luchikey.pricing.cacheReadPerM",
                    fmtSite(pricing.cacheReadPrice * scale * pRate),
                    tokenUnit,
                  )
                : null,
            ]
              .filter(Boolean)
              .join(" · ");

            return (
              <div
                key={`${period.startTime}-${period.endTime}-${idx}`}
                className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--lk-ink-2)]"
              >
                <PriceHintPill hint={hint}>
                  <StatusPill tone="info" size="sm" dot={false}>
                    {t("luchikey.pricing.periodPriceBadge", {
                      window: windowLabel,
                      multiplier: multStr,
                    })}
                  </StatusPill>
                </PriceHintPill>
                {priceParts && <span className="lk-num">{priceParts}</span>}
              </div>
            );
          })}
        </div>
      )}

      {intervalsOpen && pricing && intervals.length > 0 && (
        <PriceTierList
          rows={buildTierRows(
            pricing,
            intervals,
            rates.liveTokenRate,
            fmtSite,
            t,
            tokenUnit,
          )}
        />
      )}

      {officialTiersOpen && official && officialIntervals.length > 1 && (
        <PriceTierList
          rows={buildTierRows(
            official,
            officialIntervals,
            1,
            fmtOfficial,
            t,
            tokenUnit,
          )}
        />
      )}
    </>
  );
});
