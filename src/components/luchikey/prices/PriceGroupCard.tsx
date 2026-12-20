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
  formatMultiplier,
  resolveBaseRate,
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

const SECTION_ORDER: readonly BillingSection[] = [
  "token",
  "per_request",
  "image",
  "video",
  "other",
];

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
  defaultExpanded?: boolean;
  forceExpanded?: boolean;
  forceExpandKey?: string;
  performanceEnabled?: boolean;
  copiedModel: string | null;
  onCopyModel: (name: string) => void;
  onCreateKeyForGroup?: (groupId: number) => void;
}

export const PriceGroupCard = memo(function PriceGroupCard({
  group,
  models,
  usdToCnyRate,
  currencyMeta,
  displayCurrency = "CNY",
  groupRates,
  bindableGroupIds,
  serverTimezone,
  serverUtcOffset,
  defaultExpanded = true,
  forceExpanded = false,
  forceExpandKey = "",
  performanceEnabled = false,
  copiedModel,
  onCopyModel,
  onCreateKeyForGroup,
}: PriceGroupCardProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [collapsedWhileForced, setCollapsedWhileForced] = useState(false);
  useEffect(() => {
    setCollapsedWhileForced(false);
  }, [forceExpanded, forceExpandKey]);
  const isOpen = forceExpanded ? !collapsedWhileForced : expanded;

  const displayDescription = useMemo(() => {
    const raw = group.description;
    if (!raw) return "";
    return raw
      .replace(/\s*--+\s*/g, " · ")
      .replace(/\s{2,}/g, " ")
      .trim();
  }, [group.description]);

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
  const peakValid = groupPeakWindow(group) !== null;
  const showLongContextDisabled =
    group.longContextPricingEnabled === false &&
    models.some((m) => (m.officialPricing?.intervals.length ?? 0) > 1);

  const sections = useMemo(() => {
    const buckets = new Map<BillingSection, PricingModel[]>();
    for (const sec of SECTION_ORDER) buckets.set(sec, []);
    for (const m of models) {
      buckets.get(billingSectionOf(m))?.push(m);
    }
    return SECTION_ORDER.map((section) => {
      const list = buckets.get(section) ?? [];
      if (list.length === 0) return null;
      const priced = list.filter(modelHasPrice);
      const unpriced = list.filter((m) => !modelHasPrice(m));
      return { section, models: [...priced, ...unpriced] };
    }).filter(
      (entry): entry is { section: BillingSection; models: PricingModel[] } =>
        Boolean(entry),
    );
  }, [models]);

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
              <span title={group.name} className="truncate">
                {group.name}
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
                  copiedModel={copiedModel === model.name ? copiedModel : null}
                  onCopyModel={onCopyModel}
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
});
