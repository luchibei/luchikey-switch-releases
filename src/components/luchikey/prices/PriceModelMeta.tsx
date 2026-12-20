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

function formatIntervalRowText(
  base: TokenPriceBase,
  interval: PricingInterval,
  rate: number,
  formatAmount: (amount: number) => string,
  t: TFunction,
): string {
  const resolved = resolveIntervalPrices(base, interval, rate);
  return [
    resolved.inputPerMillion !== null
      ? t("luchikey.pricing.inputPerM", {
          price: formatAmount(resolved.inputPerMillion),
        })
      : null,
    resolved.outputPerMillion !== null
      ? t("luchikey.pricing.outputPerM", {
          price: formatAmount(resolved.outputPerMillion),
        })
      : null,
    resolved.cacheWritePerMillion !== null
      ? t("luchikey.pricing.cacheWritePerM", {
          price: formatAmount(resolved.cacheWritePerMillion),
        })
      : null,
    resolved.cacheWrite1hPerMillion !== null
      ? t("luchikey.pricing.cacheWrite1hPerM", {
          price: formatAmount(resolved.cacheWrite1hPerMillion),
        })
      : null,
    resolved.cacheWrite12hPerMillion !== null
      ? t("luchikey.pricing.cacheWrite12hPerM", {
          price: formatAmount(resolved.cacheWrite12hPerMillion),
        })
      : null,
    resolved.cacheReadPerMillion !== null
      ? t("luchikey.pricing.cacheReadPerM", {
          price: formatAmount(resolved.cacheReadPerMillion),
        })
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
): PriceTierRow[] {
  return intervals
    .slice()
    .sort((a, b) => a.minTokens - b.minTokens)
    .map((iv) => ({
      label: formatTierLabel(iv),
      text: formatIntervalRowText(base, iv, rate, formatAmount, t),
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
  displayCurrency = "CNY",
  usdToCnyRate,
  serverTimezone,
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
}) {
  const { t } = useTranslation();
  const effortEntries = pricing
    ? orderedEffortEntries(pricing.reasoningEffortMultipliers)
    : [];
  const periods =
    pricing?.billingMode === "token" ? (model.timePricing?.periods ?? []) : [];
  const tz = model.timePricing?.timezone || serverTimezone || "UTC";
  const weekdaysOnly = Boolean(model.timePricing?.weekdaysOnly);
  const peakWindow = groupPeakWindow(group);

  const hasMeta =
    effortEntries.length > 0 ||
    periods.length > 0 ||
    intervals.length > 0 ||
    officialIntervals.length > 1;

  if (!hasMeta) return null;

  const fmtSite = (amount: number) =>
    formatSiteAmount(amount, displayCurrency, usdToCnyRate, currencyMeta);
  const fmtOfficial = (amount: number) =>
    formatModelAmount(
      amount,
      officialDisplayCurrency,
      usdToCnyRate,
      officialSourceCurrency,
    );

  const tierHintText =
    model.longContextBasis === "marginal"
      ? t("luchikey.pricing.tierHintMarginal")
      : t("luchikey.pricing.tierHint");

  return (
    <>
      <div className="lk-num mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-[var(--lk-ink-3)]">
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
          <HoverTip content={t("luchikey.pricing.tierHint")}>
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
              {t("luchikey.pricing.officialTiersTitle", {
                n: officialIntervals.length,
              })}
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
                ? t("luchikey.pricing.inputPerM", {
                    price: fmtSite(pricing.inputPrice * 1e6 * pRate),
                  })
                : null,
              pricing.outputPrice !== null
                ? t("luchikey.pricing.outputPerM", {
                    price: fmtSite(pricing.outputPrice * 1e6 * pRate),
                  })
                : null,
              pricing.cacheWritePrice !== null
                ? t("luchikey.pricing.cacheWritePerM", {
                    price: fmtSite(pricing.cacheWritePrice * 1e6 * pRate),
                  })
                : null,
              pricing.cacheReadPrice !== null
                ? t("luchikey.pricing.cacheReadPerM", {
                    price: fmtSite(pricing.cacheReadPrice * 1e6 * pRate),
                  })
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
            rates.standardRate,
            fmtSite,
            t,
          )}
        />
      )}

      {officialTiersOpen && official && officialIntervals.length > 1 && (
        <PriceTierList
          rows={buildTierRows(official, officialIntervals, 1, fmtOfficial, t)}
        />
      )}
    </>
  );
});
