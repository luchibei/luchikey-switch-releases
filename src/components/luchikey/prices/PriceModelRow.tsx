import { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, Star } from "lucide-react";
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
  formatSiteAmount,
  officialDiscountLabel,
  resolveBasePriceMultipliers,
  resolveComparisonPricing,
  resolveEffectiveRates,
  resolveOfficialDisplayCurrency,
  resolveOfficialSourceCurrency,
  resolvePeakMultiplier,
  resolveTimePricingMultiplier,
  type PriceDisplayCurrency,
} from "@/lib/luchikey/modelPrice";
import { groupPeakWindow, isInputOnlyModel } from "@/lib/luchikey/priceTiers";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { cn } from "@/lib/utils";
import { CopyModelButton } from "./PriceFilters";
import { PriceHintPill } from "./PriceHintPill";
import { PriceModelMeta } from "./PriceModelMeta";
import {
  buildPrimaryLines,
  tokenScaleForUnit,
  type PriceTokenUnit,
} from "./priceLines";
import { usePeakClockSelector } from "./usePeakClock";

interface PriceModelRowProps {
  group: PricingGroup;
  model: PricingModel;
  usdToCnyRate: number;
  currencyMeta: PricingCurrency | null;
  displayCurrency?: PriceDisplayCurrency;
  groupRates?: RelayGroupRates;
  serverTimezone?: string;
  serverUtcOffset?: string;
  now?: Date;
  tokenUnit?: PriceTokenUnit;
  copiedModel: string | null;
  onCopyModel: (name: string) => void;
  favorited?: boolean;
  onToggleFavorite?: (name: string) => void;
  onCreateKeyWithModel?: (groupId: number, modelName: string) => void;
}

export const PriceModelRow = memo(function PriceModelRow({
  group,
  model,
  usdToCnyRate,
  currencyMeta,
  displayCurrency = "USD",
  groupRates,
  serverTimezone,
  serverUtcOffset,
  now,
  tokenUnit = "1M",
  copiedModel,
  onCopyModel,
  favorited = false,
  onToggleFavorite,
  onCreateKeyWithModel,
}: PriceModelRowProps) {
  const { t } = useTranslation();
  const [intervalsOpen, setIntervalsOpen] = useState(false);
  const [officialTiersOpen, setOfficialTiersOpen] = useState(false);

  const toggleIntervals = useCallback(() => setIntervalsOpen((v) => !v), []);
  const toggleOfficialTiers = useCallback(
    () => setOfficialTiersOpen((v) => !v),
    [],
  );

  const hasTimeRate =
    groupPeakWindow(group) !== null ||
    (model.timePricing?.periods.length ?? 0) > 0;
  // 仅当存在高峰/分时段配置且未显式传 now 时订阅共享分钟时钟；仅在跨峰谷边界时才触发该行重渲染
  usePeakClockSelector(hasTimeRate && now === undefined, (nowMs) => {
    if (!hasTimeRate || now !== undefined) return "";
    const d = new Date(nowMs);
    const peak = resolvePeakMultiplier(
      group,
      serverTimezone,
      serverUtcOffset,
      d,
    );
    const period = resolveTimePricingMultiplier(
      model.timePricing,
      d,
      serverTimezone,
      serverUtcOffset,
    );
    return `${peak.active ? 1 : 0}:${peak.multiplier}:${period.active ? 1 : 0}:${period.multiplier}`;
  });

  const rates = resolveEffectiveRates(group, model, {
    groupRates,
    serverTimezone,
    serverUtcOffset,
    now,
  });
  const liveDiffersFromStandard =
    (rates.peakActive || rates.periodActive) &&
    Math.abs(rates.liveTokenRate - rates.standardRate) > 1e-9;
  const effectiveDisplayRates = liveDiffersFromStandard
    ? { ...rates, standardRate: rates.liveTokenRate }
    : rates;

  const fmtSite = (amount: number) =>
    formatSiteAmount(amount, displayCurrency, usdToCnyRate, currencyMeta);

  const pricing = model.pricing;
  const comparison = resolveComparisonPricing(model);
  const official = comparison.pricing;
  const {
    lines: primaryLines,
    tiers,
    specialBadge,
  } = buildPrimaryLines(
    group,
    model,
    effectiveDisplayRates,
    t,
    fmtSite,
    tokenUnit,
  );
  const inputOnly = isInputOnlyModel(model);
  const basePriceAdjustments = resolveBasePriceMultipliers(model);
  const scale = tokenScaleForUnit(tokenUnit);

  const ourInputPerM =
    pricing && pricing.billingMode === "token" && pricing.inputPrice !== null
      ? pricing.inputPrice * 1e6 * effectiveDisplayRates.standardRate
      : null;
  const platformKey = (model.platform || group.platform || "")
    .trim()
    .toLowerCase();
  const officialSourceCurrency =
    comparison.isDefaultPricing && !official?.currency
      ? currencyMeta?.walletCurrency
        ? resolveOfficialSourceCurrency({
            currency: currencyMeta.walletCurrency,
          })
        : "USD"
      : resolveOfficialSourceCurrency(official);
  const officialDisplayCurrency = comparison.isDefaultPricing
    ? displayCurrency
    : resolveOfficialDisplayCurrency(
        official,
        model.name,
        platformKey,
        currencyMeta,
        usdToCnyRate,
      );
  const discount = officialDiscountLabel(
    ourInputPerM,
    official?.inputPrice ?? null,
    currencyMeta,
    usdToCnyRate,
    officialSourceCurrency,
  );

  const fmtOfficial = (perToken: number) =>
    comparison.isDefaultPricing
      ? fmtSite(perToken * scale)
      : formatModelAmount(
          perToken * scale,
          officialDisplayCurrency,
          usdToCnyRate,
          officialSourceCurrency,
        );

  const formatUnitLine = (key: string, price: string) => {
    const text = t(key, { price });
    return tokenUnit === "1K" ? text.replace(/\/\s*1M\b/g, "/ 1K") : text;
  };

  const officialSummary =
    official && (official.inputPrice !== null || official.outputPrice !== null)
      ? [
          official.inputPrice !== null
            ? formatUnitLine(
                "luchikey.pricing.inputPerM",
                fmtOfficial(official.inputPrice),
              )
            : null,
          official.outputPrice !== null
            ? formatUnitLine(
                "luchikey.pricing.outputPerM",
                fmtOfficial(official.outputPrice),
              )
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : official && official.perRequestPrice != null
        ? t(
            official.billingMode === "image"
              ? "luchikey.pricing.perImagePrice"
              : official.billingMode === "video"
                ? "luchikey.pricing.videoPrice"
                : "luchikey.pricing.perRequestPrice",
            {
              price: comparison.isDefaultPricing
                ? fmtSite(official.perRequestPrice)
                : formatModelAmount(
                    official.perRequestPrice,
                    officialDisplayCurrency,
                    usdToCnyRate,
                    officialSourceCurrency,
                  ),
            },
          )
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
  const effectiveLongContextBasis =
    model.longContextBasis ?? comparison.longContextBasis;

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
          {onToggleFavorite && (
            <button
              type="button"
              aria-pressed={favorited}
              aria-label={t(
                favorited
                  ? "luchikey.pricing.favoriteRemove"
                  : "luchikey.pricing.favoriteAdd",
                { name: model.name },
              )}
              title={t(
                favorited
                  ? "luchikey.pricing.favoriteRemove"
                  : "luchikey.pricing.favoriteAdd",
                { name: model.name },
              )}
              onClick={() => onToggleFavorite(model.name)}
              className={cn(
                "inline-flex h-7 w-7 items-center justify-center rounded-md motion-safe:transition-colors hover:bg-[var(--lk-fill)]",
                favorited
                  ? "text-[var(--lk-status-warn-fg)]"
                  : "text-[var(--lk-ink-3)] hover:text-[var(--lk-ink-1)]",
              )}
            >
              <Star
                className={cn("h-3.5 w-3.5", favorited && "fill-current")}
              />
            </button>
          )}
          {onCreateKeyWithModel && (
            <button
              type="button"
              aria-label={`${t("luchikey.pricing.createKeyWithModel")}: ${model.name}`}
              title={t("luchikey.pricing.createKeyWithModel")}
              onClick={() => onCreateKeyWithModel(group.id, model.name)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--lk-ink-3)] motion-safe:transition-colors hover:bg-[var(--lk-fill)] hover:text-[var(--lk-link)]"
            >
              <KeyRound className="h-3.5 w-3.5" />
            </button>
          )}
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
          {effectiveLongContextBasis === "marginal" && (
            <StatusPill tone="off" size="sm" dot={false}>
              {t("luchikey.pricing.marginalBadge")}
            </StatusPill>
          )}
          {pricing?.imageMinimumCharge != null &&
            pricing.imageMinimumCharge > 0 && (
              <PriceHintPill
                hint={t("luchikey.pricing.imageMinChargeHint", {
                  price: fmtSite(pricing.imageMinimumCharge),
                })}
              >
                <StatusPill tone="warn" size="sm" dot={false}>
                  {t("luchikey.pricing.imageMinCharge", {
                    price: fmtSite(pricing.imageMinimumCharge),
                  })}
                </StatusPill>
              </PriceHintPill>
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
          {basePriceAdjustments.length > 0 && (
            <PriceHintPill hint={t("luchikey.pricing.separatePricingHint")}>
              <StatusPill tone="warn" size="sm" dot={false}>
                {t("luchikey.pricing.separatePricing")} ·{" "}
                {basePriceAdjustments
                  .map(
                    (adj) =>
                      `${t(`luchikey.pricing.basePriceFields.${adj.field}`)} ${formatMultiplier(adj.multiplier)}×`,
                  )
                  .join(" / ")}
              </StatusPill>
            </PriceHintPill>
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
          {liveDiffersFromStandard && (
            <span className="text-[11px] text-[var(--lk-status-warn-fg)]">
              {t("luchikey.pricing.liveRateStandardNote", {
                rate: formatMultiplier(rates.standardRate),
              })}
            </span>
          )}
          {officialSummary && (
            <span className="text-[11px] text-[var(--lk-ink-3)]">
              {t(
                comparison.isDefaultPricing
                  ? "luchikey.pricing.defaultPrice"
                  : "luchikey.pricing.officialPrice",
                { price: officialSummary },
              )}
            </span>
          )}
          {officialCacheItems && (
            <span className="text-[11px] text-[var(--lk-ink-3)]">
              {comparison.isDefaultPricing
                ? t("luchikey.pricing.defaultCachePrice", {
                    items: officialCacheItems,
                    unit: tokenUnit,
                  })
                : tokenUnit === "1K"
                  ? t("luchikey.pricing.officialCachePrice", {
                      items: officialCacheItems,
                    }).replace(/\/\s*1M\b/g, "/ 1K")
                  : t("luchikey.pricing.officialCachePrice", {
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
        onToggleIntervals={toggleIntervals}
        officialTiersOpen={officialTiersOpen}
        onToggleOfficialTiers={toggleOfficialTiers}
        officialDisplayCurrency={officialDisplayCurrency}
        officialSourceCurrency={officialSourceCurrency}
        currencyMeta={currencyMeta}
        displayCurrency={displayCurrency}
        usdToCnyRate={usdToCnyRate}
        serverTimezone={serverTimezone}
        tokenUnit={tokenUnit}
        comparisonIsDefault={comparison.isDefaultPricing}
        comparisonLongContextBasis={comparison.longContextBasis}
      />
    </div>
  );
});
