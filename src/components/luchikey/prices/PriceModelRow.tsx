import { useState } from "react";
import { useTranslation } from "react-i18next";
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
  officialDiscountLabel,
  resolveEffectiveRates,
  type PriceDisplayCurrency,
} from "@/lib/luchikey/modelPrice";
import { isInputOnlyModel } from "@/lib/luchikey/priceTiers";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { cn } from "@/lib/utils";
import { CopyModelButton } from "./PriceFilters";
import { PriceModelMeta } from "./PriceModelMeta";
import { buildPrimaryLines } from "./priceLines";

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
  const [officialTiersOpen, setOfficialTiersOpen] = useState(false);

  const rates = resolveEffectiveRates(group, model, {
    groupRates,
    serverTimezone,
    serverUtcOffset,
  });

  const pricing = model.pricing;
  const official = model.officialPricing;
  const {
    lines: primaryLines,
    tiers,
    specialBadge,
  } = buildPrimaryLines(group, model, rates, t);
  const inputOnly = isInputOnlyModel(model);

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

  const fmtOfficial = (usdPerToken: number) =>
    formatModelAmount(usdPerToken * 1e6, officialDisplayCurrency, usdToCnyRate);

  const officialSummary =
    official && (official.inputPrice !== null || official.outputPrice !== null)
      ? [
          official.inputPrice !== null
            ? t("luchikey.pricing.inputPerM", {
                price: fmtOfficial(official.inputPrice),
              })
            : null,
          official.outputPrice !== null
            ? t("luchikey.pricing.outputPerM", {
                price: fmtOfficial(official.outputPrice),
              })
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : null;

  const officialCacheItems = official
    ? [
        official.cacheWritePrice !== null
          ? `${t("luchikey.pricing.cacheWriteShort")} ${fmtOfficial(official.cacheWritePrice)}`
          : null,
        official.cacheWrite1hPrice !== null
          ? `${t("luchikey.pricing.cacheWrite1hShort")} ${fmtOfficial(official.cacheWrite1hPrice)}`
          : null,
        official.cacheWrite12hPrice !== null
          ? `${t("luchikey.pricing.cacheWrite12hShort")} ${fmtOfficial(official.cacheWrite12hPrice)}`
          : null,
        official.cacheReadPrice !== null
          ? `${t("luchikey.pricing.cacheReadShort")} ${fmtOfficial(official.cacheReadPrice)}`
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  const intervals = pricing?.billingMode === "token" ? pricing.intervals : [];
  const officialIntervals = official?.intervals ?? [];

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
          {inputOnly && (
            <StatusPill tone="off" size="sm" dot={false}>
              {t("luchikey.pricing.inputOnlyTag")}
            </StatusPill>
          )}
          {model.longContextBasis === "marginal" && (
            <StatusPill tone="off" size="sm" dot={false}>
              {t("luchikey.pricing.marginalBadge")}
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
          <div
            className={cn(
              "flex flex-wrap justify-end font-semibold text-[var(--lk-ink-1)]",
              tiers ? "gap-1.5" : "gap-x-3 gap-y-0.5",
            )}
          >
            {primaryLines.map((line, idx) =>
              tiers ? (
                <span
                  key={`${idx}-${line}`}
                  className="inline-flex whitespace-nowrap rounded-lg bg-[var(--lk-fill)] px-2 py-0.5 text-[12px] font-semibold text-[var(--lk-ink-1)]"
                >
                  {line}
                </span>
              ) : (
                <span key={`${idx}-${line}`}>{line}</span>
              ),
            )}
          </div>
          {officialSummary && (
            <span className="text-[11px] text-[var(--lk-ink-3)]">
              {t("luchikey.pricing.officialPrice", { price: officialSummary })}
            </span>
          )}
          {officialCacheItems && (
            <span className="text-[11px] text-[var(--lk-ink-3)]">
              {t("luchikey.pricing.officialCachePrice", {
                items: officialCacheItems,
              })}
            </span>
          )}
        </div>
      </div>

      <PriceModelMeta
        group={group}
        model={model}
        pricing={pricing}
        official={official}
        rates={rates}
        intervals={intervals}
        officialIntervals={officialIntervals}
        intervalsOpen={intervalsOpen}
        onToggleIntervals={() => setIntervalsOpen((v) => !v)}
        officialTiersOpen={officialTiersOpen}
        onToggleOfficialTiers={() => setOfficialTiersOpen((v) => !v)}
        officialDisplayCurrency={officialDisplayCurrency}
        usdToCnyRate={usdToCnyRate}
        serverTimezone={serverTimezone}
      />
    </div>
  );
}
