import { memo, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, Plus, Sparkles } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import type {
  PricingCurrency,
  PricingGroup,
  PricingModel,
  RelayGroupRates,
} from "@/lib/api/relayPricing";
import {
  formatLocalizedGroupDescription,
  formatLocalizedGroupName,
} from "@/lib/luchikey/localizedGroupCopy";
import {
  formatMultiplier,
  primaryComparisonCost,
  resolveBaseRate,
  resolveComparisonPricing,
  resolvePeakMultiplier,
  type PriceDisplayCurrency,
} from "@/lib/luchikey/modelPrice";
import {
  billingSectionOf,
  groupPeakWindow,
  modelHasPrice,
  type BillingSection,
} from "@/lib/luchikey/priceTiers";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { GroupPerformanceStrip } from "./GroupPerformanceStrip";
import { PriceModelRow } from "./PriceModelRow";
import type { PriceTokenUnit } from "./priceLines";
import type { PriceSortOption } from "./pricePrefs";
import { usePeakClockSelector } from "./usePeakClock";

const SECTION_ORDER: readonly BillingSection[] = [
  "token",
  "per_request",
  "image",
  "video",
  "other",
];

const GroupPeakBadge = memo(function GroupPeakBadge({
  group,
  serverTimezone,
  serverUtcOffset,
  now,
}: {
  group: PricingGroup;
  serverTimezone?: string;
  serverUtcOffset?: string;
  now?: Date;
}) {
  const { t } = useTranslation();
  const liveActive = usePeakClockSelector(
    now === undefined,
    (nowMs) =>
      resolvePeakMultiplier(
        group,
        serverTimezone,
        serverUtcOffset,
        new Date(nowMs),
      ).active,
  );
  const peak = resolvePeakMultiplier(
    group,
    serverTimezone,
    serverUtcOffset,
    now,
  );
  const active = now !== undefined ? peak.active : liveActive;
  return (
    <StatusPill tone={active ? "warn" : "off"}>
      {active
        ? t("luchikey.pricing.peakActiveNow")
        : !peak.known
          ? `${t("luchikey.pricing.peakTimezoneUnknown", { defaultValue: "时区未配置 · " })}`
          : ""}
      {t("luchikey.pricing.peakWindowBadge", {
        start: group.peakStart,
        end: group.peakEnd,
        multiplier: formatMultiplier(group.peakRateMultiplier),
      })}
      {serverTimezone || serverUtcOffset
        ? ` (${serverTimezone || serverUtcOffset})`
        : ""}
    </StatusPill>
  );
});

function sectionLabelKey(section: BillingSection): string {
  switch (section) {
    case "token":
      return "luchikey.pricing.billingMode.token";
    case "per_request":
      return "luchikey.pricing.billingMode.perRequest";
    case "image":
      return "luchikey.pricing.billingMode.image";
    case "video":
      return "luchikey.pricing.billingMode.video";
    default:
      return "luchikey.pricing.otherBillingMode";
  }
}

interface PriceGroupCardProps {
  group: PricingGroup;
  models: readonly PricingModel[];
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
  defaultExpanded?: boolean;
  forceExpanded?: boolean;
  forceExpandKey?: string;
  expandAllSignal?: { seq: number; expanded: boolean } | null;
  performanceEnabled?: boolean;
  favorites?: ReadonlySet<string>;
  onToggleFavorite?: (name: string) => void;
  copiedModel: string | null;
  onCopyModel: (name: string) => void;
  onCreateKeyForGroup?: (groupId: number) => void;
  onCreateKeyWithModel?: (groupId: number, modelName: string) => void;
}

export const PriceGroupCard = memo(function PriceGroupCard({
  group,
  models,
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
  defaultExpanded = true,
  forceExpanded = false,
  forceExpandKey = "",
  expandAllSignal = null,
  performanceEnabled = false,
  favorites,
  onToggleFavorite,
  copiedModel,
  onCopyModel,
  onCreateKeyForGroup,
  onCreateKeyWithModel,
}: PriceGroupCardProps) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [collapsedWhileForced, setCollapsedWhileForced] = useState(false);
  useEffect(() => {
    setCollapsedWhileForced(false);
  }, [forceExpanded, forceExpandKey]);
  useEffect(() => {
    if (!expandAllSignal) return;
    setExpanded(expandAllSignal.expanded);
    setCollapsedWhileForced(!expandAllSignal.expanded);
  }, [expandAllSignal]);
  const isOpen = forceExpanded ? !collapsedWhileForced : expanded;

  const displayName = useMemo(
    () => formatLocalizedGroupName(group, i18n.language) || group.name,
    [group, i18n.language],
  );
  const displayDescription = useMemo(
    () => formatLocalizedGroupDescription(group, i18n.language),
    [group, i18n.language],
  );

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

  const peakKnown = resolvePeakMultiplier(
    group,
    serverTimezone,
    serverUtcOffset,
    now,
  ).known;
  const peakValid = groupPeakWindow(group) !== null;
  const showLongContextDisabled =
    group.longContextPricingEnabled === false &&
    models.some(
      (m) => (resolveComparisonPricing(m).pricing?.intervals.length ?? 0) > 1,
    );

  const sections = useMemo(() => {
    const buckets = new Map<BillingSection, PricingModel[]>();
    for (const sec of SECTION_ORDER) buckets.set(sec, []);
    for (const m of models) {
      buckets.get(billingSectionOf(m))?.push(m);
    }
    const sortModels = (list: PricingModel[]): PricingModel[] => {
      const sorted = list.slice();
      const costOf = (m: PricingModel) =>
        primaryComparisonCost(group, m, {
          groupRates,
          serverTimezone,
          serverUtcOffset,
          now,
        });
      sorted.sort((a, b) => {
        const aFav = favorites?.has(a.name) ? 1 : 0;
        const bFav = favorites?.has(b.name) ? 1 : 0;
        if (aFav !== bFav) return bFav - aFav;
        if (sortBy === "priceAsc") {
          return costOf(a) - costOf(b) || a.name.localeCompare(b.name);
        }
        if (sortBy === "priceDesc") {
          const ca = costOf(a);
          const cb = costOf(b);
          const aInf = !Number.isFinite(ca);
          const bInf = !Number.isFinite(cb);
          if (aInf !== bInf) return aInf ? 1 : -1;
          return cb - ca || a.name.localeCompare(b.name);
        }
        if (sortBy === "name") {
          return a.name.localeCompare(b.name);
        }
        return 0;
      });
      return sorted;
    };
    return SECTION_ORDER.map((section) => {
      const list = buckets.get(section) ?? [];
      if (list.length === 0) return null;
      const priced = sortModels(list.filter(modelHasPrice));
      const unpriced = sortModels(list.filter((m) => !modelHasPrice(m)));
      return { section, models: [...priced, ...unpriced] };
    }).filter(
      (entry): entry is { section: BillingSection; models: PricingModel[] } =>
        Boolean(entry),
    );
  }, [
    models,
    group,
    groupRates,
    serverTimezone,
    serverUtcOffset,
    now,
    sortBy,
    favorites,
  ]);

  return (
    <section
      data-testid={`lk-price-group-${group.id}`}
      className="lk-row rounded-[22px] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (forceExpanded) setCollapsedWhileForced((v) => !v);
                else setExpanded((v) => !v);
              }}
              aria-expanded={isOpen}
              className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-left text-[15px] font-bold text-[var(--lk-ink-1)] hover:text-[var(--lk-link)]"
            >
              {isOpen ? (
                <ChevronDown className="h-4 w-4 shrink-0" />
              ) : (
                <ChevronRight className="h-4 w-4 shrink-0" />
              )}
              <span title={displayName} className="truncate">
                {displayName}
              </span>
            </button>
            <StatusPill tone="off">
              {formatPlatformName(group.platform, t)}
            </StatusPill>
            {baseRate === 0 ? (
              <StatusPill tone="ok">
                {t("luchikey.pricing.freeRate")}
              </StatusPill>
            ) : (
              <StatusPill tone="info">
                <span className="lk-num">
                  {hasPersonalDiff
                    ? t("luchikey.pricing.personalRateInline", {
                        personal: formatMultiplier(baseRate),
                        original: formatMultiplier(group.rateMultiplier),
                      })
                    : t("luchikey.pricing.rateBadge", {
                        rate: formatMultiplier(baseRate),
                      })}
                </span>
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
            {group.allowImageGeneration && (
              <StatusPill
                tone="info"
                icon={Sparkles}
                className="bg-[var(--lk-badge-purple-bg)] text-[var(--lk-badge-purple-fg)]"
              >
                {t("luchikey.pricing.imageSupportedTag")}
              </StatusPill>
            )}
            {peakValid && (
              <GroupPeakBadge
                group={group}
                serverTimezone={serverTimezone}
                serverUtcOffset={serverUtcOffset}
                now={now}
              />
            )}
          </div>
          {displayDescription && (
            <p className="mt-1 text-[12px] leading-4 text-[var(--lk-ink-3)]">
              {displayDescription}
            </p>
          )}
          {peakValid && (
            <p className="lk-num mt-1 text-[11.5px] text-[var(--lk-ink-3)]">
              {t("luchikey.pricing.peakDeferredNote", {
                start: group.peakStart,
                end: group.peakEnd,
                multiplier: formatMultiplier(group.peakRateMultiplier),
              })}
              {serverTimezone || serverUtcOffset
                ? ` (${serverTimezone || serverUtcOffset})`
                : !peakKnown
                  ? ` (${t("luchikey.pricing.peakTimezoneUnknownHint", { defaultValue: "服务器时区未配置，暂按常规倍率展示" })})`
                  : ""}
            </p>
          )}
          {showLongContextDisabled && (
            <p className="mt-1 text-[11.5px] text-[var(--lk-ink-3)]">
              {t("luchikey.pricing.longContextDisabledNote")}
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
            {t("luchikey.pricing.modelsCount", { n: models.length })}
          </span>
          {bindable && onCreateKeyForGroup && (
            <PillButton
              size="sm"
              variant="outline"
              icon={Plus}
              onClick={() => onCreateKeyForGroup(group.id)}
            >
              {t("luchikey.pricing.createKeyWithGroup")}
            </PillButton>
          )}
        </div>
      </div>

      {isOpen && (
        <div className="mt-3 flex flex-col gap-2">
          {performanceEnabled && (
            <GroupPerformanceStrip
              groupId={group.id}
              enabled={isOpen && performanceEnabled}
            />
          )}
          {sections.map(({ section, models: sectionModels }) => (
            <div key={section} className="flex flex-col gap-2">
              {sections.length >= 2 && (
                <div className="px-1 pt-1 text-[11.5px] font-semibold text-[var(--lk-ink-3)]">
                  {t("luchikey.pricing.sectionTitle", {
                    label: t(sectionLabelKey(section)),
                    n: sectionModels.length,
                  })}
                </div>
              )}
              {sectionModels.map((model) => (
                <PriceModelRow
                  key={`${group.id}-${model.platform}-${model.name}`}
                  group={group}
                  model={model}
                  usdToCnyRate={usdToCnyRate}
                  currencyMeta={currencyMeta}
                  displayCurrency={displayCurrency}
                  groupRates={groupRates}
                  serverTimezone={serverTimezone}
                  serverUtcOffset={serverUtcOffset}
                  now={now}
                  tokenUnit={tokenUnit}
                  copiedModel={copiedModel === model.name ? copiedModel : null}
                  onCopyModel={onCopyModel}
                  favorited={favorites?.has(model.name) ?? false}
                  onToggleFavorite={onToggleFavorite}
                  onCreateKeyWithModel={
                    bindable ? onCreateKeyWithModel : undefined
                  }
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
});
