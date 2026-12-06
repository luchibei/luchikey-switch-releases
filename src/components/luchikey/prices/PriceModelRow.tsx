import { useState } from "react";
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
  formatModelAmount,
  formatMultiplier,
  formatSiteCnyAmount,
  officialDiscountLabel,
  resolveEffectiveRates,
  resolveIntervalPrices,
  type PriceDisplayCurrency,
} from "@/lib/luchikey/modelPrice";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { CopyModelButton } from "./PriceFilters";

interface PriceModelRowProps {
  group: PricingGroup;
  model: PricingModel;
  usdToCnyRate: number;
  currencyMeta: PricingCurrency | null;
  groupRates?: RelayGroupRates;
  serverTimezone?: string;
  serverUtcOffset?: string;
  copiedModel: string | null;
  onCopyModel: (name: string) => void;
}

export function PriceModelRow({
  group,
  model,
  usdToCnyRate,
  currencyMeta,
  groupRates,
  serverTimezone,
  serverUtcOffset,
  copiedModel,
  onCopyModel,
}: PriceModelRowProps) {
  const { t } = useTranslation();
  const [intervalsOpen, setIntervalsOpen] = useState(false);

  const rates = resolveEffectiveRates(group, model, {
    groupRates,
    serverTimezone,
    serverUtcOffset,
  });

  const pricing = model.pricing;
  const official = model.officialPricing;
  const fmt = (amount: number) => formatSiteCnyAmount(amount);

  const effortEntries = pricing
    ? Object.entries(pricing.reasoningEffortMultipliers).filter(
        ([, val]) => Number.isFinite(val) && val > 0,
      )
    : [];

  let primaryLines: string[] = [];
  let specialBadge: string | null = null;

  if (!pricing) {
    primaryLines = [t("luchikey.pricing.noPrice")];
  } else if (pricing.billingMode === "per_request") {
    primaryLines =
      pricing.perRequestPrice !== null
        ? [
            t("luchikey.pricing.perRequestPrice", {
              price: fmt(pricing.perRequestPrice * rates.standardRate),
            }),
          ]
        : [t("luchikey.pricing.noPrice")];
  } else if (pricing.billingMode === "image") {
    if (pricing.imageInputPrice !== null) {
      primaryLines.push(
        t("luchikey.pricing.imageInPrice", {
          price: fmt(pricing.imageInputPrice * rates.imageRate),
        }),
      );
    }
    if (pricing.imageOutputPrice !== null) {
      primaryLines.push(
        t("luchikey.pricing.imageOutPrice", {
          price: fmt(pricing.imageOutputPrice * rates.imageRate),
        }),
      );
    }
    if (pricing.perRequestPrice !== null && primaryLines.length === 0) {
      primaryLines.push(
        t("luchikey.pricing.perRequestPrice", {
          price: fmt(pricing.perRequestPrice * rates.imageRate),
        }),
      );
    }
    if (pricing.imageMinimumCharge !== null) {
      primaryLines.push(
        t("luchikey.pricing.imageMinCharge", {
          price: fmt(pricing.imageMinimumCharge),
        }),
      );
    }
    if (primaryLines.length === 0) {
      primaryLines.push(t("luchikey.pricing.noPrice"));
    }
    if (group.imageRateIndependent) {
      specialBadge = t("luchikey.pricing.imageIndependentRate", {
        rate: formatMultiplier(group.imageRateMultiplier),
      });
    }
  } else if (pricing.billingMode === "video") {
    if (pricing.perRequestPrice !== null) {
      primaryLines.push(
        t("luchikey.pricing.videoPrice", {
          price: fmt(pricing.perRequestPrice * rates.videoRate),
        }),
      );
    } else if (pricing.outputPrice !== null) {
      primaryLines.push(
        t("luchikey.pricing.videoPerM", {
          price: fmt(pricing.outputPrice * 1e6 * rates.videoRate),
        }),
      );
    } else if (pricing.inputPrice !== null) {
      primaryLines.push(
        t("luchikey.pricing.videoPerM", {
          price: fmt(pricing.inputPrice * 1e6 * rates.videoRate),
        }),
      );
    } else {
      primaryLines.push(t("luchikey.pricing.noPrice"));
    }
    if (group.videoRateIndependent) {
      specialBadge = t("luchikey.pricing.videoIndependentRate", {
        rate: formatMultiplier(group.videoRateMultiplier),
      });
    }
  } else if (pricing.billingMode === "token") {
    if (pricing.inputPrice !== null) {
      primaryLines.push(
        t("luchikey.pricing.inputPerM", {
          price: fmt(pricing.inputPrice * 1e6 * rates.standardRate),
        }),
      );
    }
    if (pricing.outputPrice !== null) {
      primaryLines.push(
        t("luchikey.pricing.outputPerM", {
          price: fmt(pricing.outputPrice * 1e6 * rates.standardRate),
        }),
      );
    }
    if (pricing.cacheWritePrice !== null) {
      primaryLines.push(
        t("luchikey.pricing.cacheWritePerM", {
          price: fmt(pricing.cacheWritePrice * 1e6 * rates.standardRate),
        }),
      );
    }
    if (pricing.cacheWrite1hPrice !== null) {
      primaryLines.push(
        t("luchikey.pricing.cacheWrite1hPerM", {
          price: fmt(pricing.cacheWrite1hPrice * 1e6 * rates.standardRate),
        }),
      );
    }
    if (pricing.cacheWrite12hPrice !== null) {
      primaryLines.push(
        t("luchikey.pricing.cacheWrite12hPerM", {
          price: fmt(pricing.cacheWrite12hPrice * 1e6 * rates.standardRate),
        }),
      );
    }
    if (pricing.cacheReadPrice !== null) {
      primaryLines.push(
        t("luchikey.pricing.cacheReadPerM", {
          price: fmt(pricing.cacheReadPrice * 1e6 * rates.standardRate),
        }),
      );
    }
    if (pricing.imageMinimumCharge !== null) {
      primaryLines.push(
        t("luchikey.pricing.imageMinCharge", {
          price: fmt(pricing.imageMinimumCharge),
        }),
      );
    }
    if (primaryLines.length === 0) {
      primaryLines.push(t("luchikey.pricing.noPrice"));
    }
  } else {
    primaryLines = [t("luchikey.pricing.otherBillingMode")];
  }

  const ourInputPerM =
    pricing && pricing.billingMode === "token" && pricing.inputPrice !== null
      ? pricing.inputPrice * 1e6 * rates.standardRate
      : null;
  const modelNameKey = model.name.trim().toLowerCase();
  const platformKey = (model.platform || group.platform || "")
    .trim()
    .toLowerCase();
  const modelCurrencies = currencyMeta?.officialModelCurrencies;
  const platformCurrencies = currencyMeta?.officialPlatformCurrencies;
  const hasOwn = (map: Record<string, string> | undefined, key: string) =>
    Boolean(map && Object.prototype.hasOwnProperty.call(map, key));
  const officialCurrencyCode = (
    (hasOwn(modelCurrencies, modelNameKey)
      ? modelCurrencies?.[modelNameKey]
      : undefined) ??
    (hasOwn(modelCurrencies, model.name)
      ? modelCurrencies?.[model.name]
      : undefined) ??
    (hasOwn(platformCurrencies, platformKey)
      ? platformCurrencies?.[platformKey]
      : undefined) ??
    currencyMeta?.officialCurrency ??
    "USD"
  )
    .trim()
    .toUpperCase();
  const discount = officialDiscountLabel(
    ourInputPerM,
    official?.inputPrice ?? null,
    currencyMeta,
    usdToCnyRate,
  );
  const officialDisplayCurrency: PriceDisplayCurrency =
    officialCurrencyCode === "CNY" && usdToCnyRate > 0 ? "CNY" : "USD";

  const officialSummary =
    official && (official.inputPrice !== null || official.outputPrice !== null)
      ? [
          official.inputPrice !== null
            ? t("luchikey.pricing.inputPerM", {
                price: formatModelAmount(
                  official.inputPrice * 1e6,
                  officialDisplayCurrency,
                  usdToCnyRate,
                ),
              })
            : null,
          official.outputPrice !== null
            ? t("luchikey.pricing.outputPerM", {
                price: formatModelAmount(
                  official.outputPrice * 1e6,
                  officialDisplayCurrency,
                  usdToCnyRate,
                ),
              })
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : null;

  const intervals =
    pricing && group.longContextPricingEnabled ? pricing.intervals : [];

  return (
    <div className="rounded-2xl border border-[var(--lk-line)] bg-[var(--lk-page)] px-3.5 py-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            title={model.name}
            className="truncate font-mono text-[13px] font-semibold text-[var(--lk-ink-1)]"
          >
            {model.name}
          </span>
          <CopyModelButton
            copied={copiedModel === model.name}
            onCopy={() => onCopyModel(model.name)}
          />
          {model.platform && model.platform !== group.platform && (
            <StatusPill tone="off">
              {formatPlatformName(model.platform, t)}
            </StatusPill>
          )}
          {specialBadge && <StatusPill tone="info">{specialBadge}</StatusPill>}
          {rates.periodActive && (
            <StatusPill tone="warn">
              {t("luchikey.pricing.periodActiveNow", {
                multiplier: formatMultiplier(rates.periodMultiplier),
              })}
            </StatusPill>
          )}
          {discount !== null && (
            <StatusPill tone="ok">
              {t("luchikey.pricing.officialDiscount", {
                discount,
                percent: Math.round(discount * 10),
              })}
            </StatusPill>
          )}
        </div>

        <div className="lk-num ms-auto flex flex-col items-end gap-0.5 text-right text-[12.5px]">
          <div className="flex flex-wrap justify-end gap-x-3 gap-y-0.5 font-semibold text-[var(--lk-ink-1)]">
            {primaryLines.map((line, idx) => (
              <span key={`${idx}-${line}`}>{line}</span>
            ))}
          </div>
          {officialSummary && (
            <span className="text-[11px] text-[var(--lk-ink-3)]">
              {t("luchikey.pricing.officialPrice", { price: officialSummary })}
            </span>
          )}
        </div>
      </div>

      {(effortEntries.length > 0 ||
        (model.timePricing && model.timePricing.periods.length > 0) ||
        intervals.length > 0) && (
        <div className="lk-num mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--lk-ink-3)]">
          {effortEntries.length > 0 && (
            <span>
              {t("luchikey.pricing.reasoningEffortNote", {
                items: effortEntries
                  .map(([k, v]) => `${k} ${formatMultiplier(v)}×`)
                  .join(" · "),
              })}
            </span>
          )}
          {model.timePricing?.periods.map((period, idx) => (
            <span key={`${period.startTime}-${idx}`}>
              {t("luchikey.pricing.periodRuleNote", {
                start: period.startTime,
                end: period.endTime,
                multiplier: formatMultiplier(period.multiplier),
                tz: model.timePricing?.timezone || serverTimezone || "UTC",
              })}
              {model.timePricing?.weekdaysOnly
                ? ` (${t("luchikey.pricing.periodWeekdaysOnly")})`
                : ""}
            </span>
          ))}
          {intervals.length > 0 && (
            <button
              type="button"
              aria-expanded={intervalsOpen}
              onClick={() => setIntervalsOpen((v) => !v)}
              className="inline-flex items-center gap-1 font-medium text-[var(--lk-link)] hover:underline"
            >
              {intervalsOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              {t("luchikey.pricing.intervalsTitle", { n: intervals.length })}
            </button>
          )}
        </div>
      )}

      {intervalsOpen && pricing && intervals.length > 0 && (
        <div className="mt-2 grid gap-1.5 border-t border-[var(--lk-line)] pt-2">
          {intervals.map((interval, idx) => {
            const resolved = resolveIntervalPrices(
              pricing,
              interval,
              rates.standardRate,
            );
            const parts = [
              resolved.inputPerMillion !== null
                ? t("luchikey.pricing.inputPerM", {
                    price: fmt(resolved.inputPerMillion),
                  })
                : null,
              resolved.outputPerMillion !== null
                ? t("luchikey.pricing.outputPerM", {
                    price: fmt(resolved.outputPerMillion),
                  })
                : null,
              resolved.cacheWritePerMillion !== null
                ? t("luchikey.pricing.cacheWritePerM", {
                    price: fmt(resolved.cacheWritePerMillion),
                  })
                : null,
              resolved.cacheWrite1hPerMillion !== null
                ? t("luchikey.pricing.cacheWrite1hPerM", {
                    price: fmt(resolved.cacheWrite1hPerMillion),
                  })
                : null,
              resolved.cacheWrite12hPerMillion !== null
                ? t("luchikey.pricing.cacheWrite12hPerM", {
                    price: fmt(resolved.cacheWrite12hPerMillion),
                  })
                : null,
              resolved.cacheReadPerMillion !== null
                ? t("luchikey.pricing.cacheReadPerM", {
                    price: fmt(resolved.cacheReadPerMillion),
                  })
                : null,
              resolved.perRequest !== null
                ? t("luchikey.pricing.perRequestPrice", {
                    price: fmt(resolved.perRequest),
                  })
                : null,
            ].filter(Boolean);
            return (
              <div
                key={`${interval.tierLabel}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--lk-ink-2)]"
              >
                <span className="font-medium">
                  {interval.tierLabel || `${interval.minTokens}+`}
                </span>
                <span className="lk-num">{parts.join(" · ")}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
