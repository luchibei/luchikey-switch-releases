import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, Plus, RefreshCw, Search, X } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import { HoverTip } from "@/components/ui/hover-tip";
import { Input } from "@/components/ui/input";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  pricingApi,
  type AvailableChannel,
  type AvailableChannelPlatformSection,
  type AvailableChannelSupportedModel,
  type ModelPricingDetails,
  type PricingCurrency,
  type RelayGroupRates,
} from "@/lib/api/relayPricing";
import { copyText } from "@/lib/clipboard";
import {
  formatLocalizedGroupName,
  groupSearchHaystack,
} from "@/lib/luchikey/localizedGroupCopy";
import {
  formatMultiplier,
  formatSiteAmount,
  isValidPeakWindow,
  type PriceDisplayCurrency,
} from "@/lib/luchikey/modelPrice";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useGroupRates } from "../account/pricingQueries";
import { retryTransient } from "../account/queries";
import { requestCreateKey } from "../keys/createKeyIntent";

export const AVAILABLE_CHANNELS_QUERY_KEY = [
  "luchikey-relay",
  "available-channels",
] as const;

function channelStatusTone(
  status: string,
): "ok" | "warn" | "exhausted" | "info" {
  const norm = status.trim().toLowerCase();
  if (
    norm === "active" ||
    norm === "enabled" ||
    norm === "healthy" ||
    norm === "ok"
  ) {
    return "ok";
  }
  if (norm === "degraded" || norm === "warning") return "warn";
  if (norm === "disabled" || norm === "inactive" || norm === "error") {
    return "exhausted";
  }
  return "info";
}

function channelStatusLabel(
  t: (key: string) => string,
  status: string,
): string {
  const norm = status.trim().toLowerCase();
  if (
    norm === "active" ||
    norm === "enabled" ||
    norm === "healthy" ||
    norm === "ok"
  ) {
    return t("luchikey.pricing.channels.statusActive");
  }
  if (norm === "degraded" || norm === "warning") {
    return t("luchikey.pricing.channels.statusDegraded");
  }
  if (norm === "disabled" || norm === "inactive" || norm === "error") {
    return t("luchikey.pricing.channels.statusDisabled");
  }
  return status || t("luchikey.pricing.channels.statusActive");
}

function isUnsupportedGatewayError(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.status === 404 || error.status === 501 || error.kind === "notFound")
  );
}

function formatModelPricingTip(
  pricing: ModelPricingDetails | null | undefined,
  t: (key: string, opts?: Record<string, unknown>) => string,
  fmtAmount: (amount: number) => string,
): string | null {
  if (!pricing) return null;
  const parts: string[] = [];
  if (
    pricing.billingMode === "per_request" &&
    pricing.perRequestPrice != null
  ) {
    parts.push(
      t("luchikey.pricing.perRequestPrice", {
        price: fmtAmount(pricing.perRequestPrice),
      }),
    );
  } else if (
    pricing.billingMode === "image" &&
    pricing.perRequestPrice != null
  ) {
    parts.push(
      t("luchikey.pricing.perImagePrice", {
        price: fmtAmount(pricing.perRequestPrice),
      }),
    );
  } else if (
    pricing.billingMode === "video" &&
    pricing.perRequestPrice != null
  ) {
    parts.push(
      t("luchikey.pricing.videoPrice", {
        price: fmtAmount(pricing.perRequestPrice),
      }),
    );
  } else {
    if (pricing.inputPrice != null) {
      parts.push(
        t("luchikey.pricing.inputPerM", {
          price: fmtAmount(pricing.inputPrice * 1e6),
        }),
      );
    }
    if (pricing.outputPrice != null) {
      parts.push(
        t("luchikey.pricing.outputPerM", {
          price: fmtAmount(pricing.outputPrice * 1e6),
        }),
      );
    }
    if (pricing.cacheReadPrice != null) {
      parts.push(
        t("luchikey.pricing.cacheReadPerM", {
          price: fmtAmount(pricing.cacheReadPrice * 1e6),
        }),
      );
    }
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function sectionMatchesQuery(
  sec: AvailableChannelPlatformSection,
  queryLower: string,
  t: (key: string) => string,
  locale: string,
): boolean {
  if (
    sec.platform.toLowerCase().includes(queryLower) ||
    (sec.platform &&
      formatPlatformName(sec.platform, t).toLowerCase().includes(queryLower)) ||
    sec.groups.some((g) =>
      groupSearchHaystack({ name: g.name }, locale).includes(queryLower),
    ) ||
    sec.models.some((m) => m.toLowerCase().includes(queryLower))
  ) {
    return true;
  }
  return false;
}

/**
 * 「可用渠道」视图：对接 `GET /channels/available`，展示渠道名称、状态、分组（含个人覆盖倍率、
 * 专属/订阅/高峰徽章、一键建 Key）与可点击复制/悬停看价的模型芯片。
 */
export function AvailableChannelsView({
  signedIn,
  onCreateKeyForGroup,
  currencyMeta = null,
  displayCurrency = "USD",
  usdToCnyRate = 0,
  serverTimezone,
  serverUtcOffset,
}: {
  signedIn: boolean;
  onCreateKeyForGroup?: (groupId: number) => void;
  currencyMeta?: PricingCurrency | null;
  displayCurrency?: PriceDisplayCurrency;
  usdToCnyRate?: number;
  serverTimezone?: string;
  serverUtcOffset?: string;
}) {
  const { t, i18n } = useTranslation();
  const fmtAmount = useCallback(
    (amount: number) =>
      formatSiteAmount(amount, displayCurrency, usdToCnyRate, currencyMeta),
    [displayCurrency, usdToCnyRate, currencyMeta],
  );
  const searchId = useId();
  const [search, setSearch] = useState("");
  const [copiedModel, setCopiedModel] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const channelsQuery = useQuery({
    queryKey: AVAILABLE_CHANNELS_QUERY_KEY,
    queryFn: () => pricingApi.availableChannels(),
    enabled: signedIn,
    staleTime: 60_000,
    retry: retryTransient,
  });
  const groupRatesQuery = useGroupRates(signedIn);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const handleCopyModel = useCallback(
    (modelId: string) => {
      void (async () => {
        try {
          await copyText(modelId);
          setCopiedModel(modelId);
          toast.success(t("luchikey.pricing.copiedModelId", { name: modelId }));
          if (copyTimerRef.current !== null) {
            window.clearTimeout(copyTimerRef.current);
          }
          copyTimerRef.current = window.setTimeout(
            () => setCopiedModel(null),
            1500,
          );
        } catch (error) {
          toast.error(relayErrorMessage(t, error));
        }
      })();
    },
    [t],
  );

  const handleCreateKey = useCallback(
    (groupId: number) => {
      if (onCreateKeyForGroup) {
        onCreateKeyForGroup(groupId);
      } else {
        requestCreateKey({ groupId });
      }
    },
    [onCreateKeyForGroup],
  );

  const queryLower = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    const items = channelsQuery.data ?? [];
    if (!queryLower) return items;
    const result: AvailableChannel[] = [];
    for (const ch of items) {
      const channelHeaderMatch =
        ch.name.toLowerCase().includes(queryLower) ||
        ch.platform.toLowerCase().includes(queryLower) ||
        (ch.platform &&
          formatPlatformName(ch.platform, t)
            .toLowerCase()
            .includes(queryLower)) ||
        ch.description.toLowerCase().includes(queryLower);
      const sections = ch.platforms ?? [];
      if (sections.length > 0) {
        if (channelHeaderMatch) {
          result.push(ch);
          continue;
        }
        // 搜索时自动剪枝无匹配的平台分区
        const matchedSections = sections.filter((sec) =>
          sectionMatchesQuery(sec, queryLower, t, i18n.language),
        );
        if (matchedSections.length > 0) {
          result.push({ ...ch, platforms: matchedSections });
        }
        continue;
      }
      if (
        channelHeaderMatch ||
        ch.groupNames.some((g) =>
          groupSearchHaystack({ name: g }, i18n.language).includes(queryLower),
        ) ||
        ch.models.some((m) => m.toLowerCase().includes(queryLower))
      ) {
        result.push(ch);
      }
    }
    return result;
  }, [channelsQuery.data, queryLower, t, i18n.language]);

  if (channelsQuery.isLoading && !channelsQuery.data) {
    return (
      <div className="flex flex-col gap-3">
        {[0, 1, 2].map((idx) => (
          <div
            key={idx}
            className="lk-row h-24 rounded-[22px] bg-[var(--lk-fill)] p-4 motion-safe:animate-pulse"
          />
        ))}
      </div>
    );
  }

  if (channelsQuery.isError && !channelsQuery.data) {
    const unsupported = isUnsupportedGatewayError(channelsQuery.error);
    return (
      <div
        data-testid="lk-available-channels-error"
        className="lk-row flex flex-col items-start gap-3 rounded-[22px] p-5"
      >
        <p className="m-0 text-[13.5px] font-medium text-[var(--lk-ink-1)]">
          {unsupported
            ? t("luchikey.pricing.channels.unsupported")
            : t("luchikey.pricing.channels.loadFailed", {
                error: relayErrorMessage(t, channelsQuery.error),
              })}
        </p>
        {!unsupported && (
          <PillButton
            size="sm"
            variant="outline"
            icon={RefreshCw}
            loading={channelsQuery.isFetching}
            onClick={() => void channelsQuery.refetch()}
          >
            {t("luchikey.pricing.refresh")}
          </PillButton>
        )}
      </div>
    );
  }

  const allChannels = channelsQuery.data ?? [];
  const staleErrorBanner =
    channelsQuery.isError && channelsQuery.data ? (
      <div
        data-testid="lk-available-channels-stale-error"
        className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--lk-status-warn-bg)] px-4 py-2 text-[12.5px] text-[var(--lk-status-warn-fg)]"
      >
        <span>
          {t("luchikey.pricing.channels.loadFailed", {
            error: relayErrorMessage(t, channelsQuery.error),
          })}
        </span>
        <PillButton
          size="sm"
          variant="outline"
          icon={RefreshCw}
          loading={channelsQuery.isFetching}
          onClick={() => void channelsQuery.refetch()}
        >
          {t("luchikey.pricing.refresh")}
        </PillButton>
      </div>
    ) : null;

  if (allChannels.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        {staleErrorBanner}
        <div
          data-testid="lk-available-channels-empty"
          className="lk-row flex flex-col items-start gap-2 rounded-[22px] p-5"
        >
          <p className="m-0 text-[13.5px] text-[var(--lk-ink-2)]">
            {t("luchikey.pricing.channels.empty")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="lk-available-channels-view"
      className="flex flex-col gap-3.5"
    >
      {staleErrorBanner}
      <div className="relative max-w-[360px]">
        <label htmlFor={searchId} className="sr-only">
          {t("luchikey.pricing.channels.searchPlaceholder")}
        </label>
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--lk-ink-3)]"
        />
        <Input
          id={searchId}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t("luchikey.pricing.channels.searchPlaceholder")}
          className="h-9 rounded-full border-[color:var(--lk-control-border)] bg-[var(--lk-fill)] pl-8 pr-9 text-[13px] text-[var(--lk-ink-1)] hover:border-[color:var(--lk-ink-3)] focus:bg-[var(--lk-page)]"
        />
        {search && (
          <button
            type="button"
            aria-label={t("luchikey.keyTools.clearSearch")}
            onClick={() => setSearch("")}
            className="absolute end-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="lk-row rounded-[22px] p-5 text-[13.5px] text-[var(--lk-ink-2)]">
          {t("luchikey.pricing.channels.noMatch")}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {filtered.map((channel, index) => (
            <ChannelCard
              key={
                channel.id > 0
                  ? `id-${channel.id}`
                  : `ch-${channel.name}-${index}`
              }
              channel={channel}
              index={index}
              groupRates={groupRatesQuery.data}
              copiedModel={copiedModel}
              onCopyModel={handleCopyModel}
              onCreateKeyForGroup={signedIn ? handleCreateKey : undefined}
              fmtAmount={fmtAmount}
              serverTimezone={serverTimezone}
              serverUtcOffset={serverUtcOffset}
            />
          ))}
        </div>
      )}
    </div>
  );
}

const ModelChipButton = memo(function ModelChipButton({
  name,
  pricing,
  copied,
  onCopy,
  fmtAmount,
}: {
  name: string;
  pricing?: ModelPricingDetails | null;
  copied: boolean;
  onCopy: (name: string) => void;
  fmtAmount: (amount: number) => string;
}) {
  const { t } = useTranslation();
  const pricingTip = formatModelPricingTip(pricing, t, fmtAmount);
  const tipContent = pricingTip
    ? `${pricingTip} · ${t("luchikey.pricing.channels.copyModelHint")}`
    : t("luchikey.pricing.channels.copyModelHint");

  return (
    <HoverTip content={tipContent}>
      <button
        type="button"
        onClick={() => onCopy(name)}
        aria-label={`${name} — ${t("luchikey.pricing.copyModelId")}`}
        className="inline-flex items-center gap-1 rounded-lg bg-[var(--lk-fill)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--lk-ink-1)] motion-safe:transition-colors hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-link)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
      >
        <span>{name}</span>
        {copied ? (
          <Check
            aria-hidden="true"
            className="h-3 w-3 shrink-0 text-[var(--lk-status-ok-fg)]"
          />
        ) : (
          <Copy
            aria-hidden="true"
            className="h-2.5 w-2.5 shrink-0 opacity-50"
          />
        )}
      </button>
    </HoverTip>
  );
});

const ChannelCard = memo(function ChannelCard({
  channel,
  index,
  groupRates,
  copiedModel,
  onCopyModel,
  onCreateKeyForGroup,
  fmtAmount,
  serverTimezone,
  serverUtcOffset,
}: {
  channel: AvailableChannel;
  index: number;
  groupRates?: RelayGroupRates;
  copiedModel: string | null;
  onCopyModel: (name: string) => void;
  onCreateKeyForGroup?: (groupId: number) => void;
  fmtAmount: (amount: number) => string;
  serverTimezone?: string;
  serverUtcOffset?: string;
}) {
  const { t, i18n } = useTranslation();
  const sections = channel.platforms ?? [];
  const hasSections = sections.length > 0;
  const [expanded, setExpanded] = useState(false);
  const uniqueGroups = useMemo(() => {
    const names = channel.groupNames ?? [];
    const ids = channel.groupIds ?? [];
    return Array.from(new Set(names)).map((raw, idx) => ({
      raw,
      display: formatLocalizedGroupName(raw, i18n.language) || raw,
      id: ids[idx] ?? 0,
    }));
  }, [channel.groupNames, channel.groupIds, i18n.language]);
  const uniqueModels = useMemo(
    () => Array.from(new Set(channel.models ?? [])),
    [channel.models],
  );
  const shownModels = expanded ? uniqueModels : uniqueModels.slice(0, 8);
  const hiddenCount = uniqueModels.length - shownModels.length;

  return (
    <article
      data-testid="lk-available-channel-card"
      className="lk-row flex flex-col gap-2.5 rounded-[20px] px-4 py-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="m-0 truncate text-[14.5px] font-extrabold text-[var(--lk-ink-1)]">
            {channel.name || `#${channel.id > 0 ? channel.id : index + 1}`}
          </h3>
          {!hasSections && channel.platform && (
            <StatusPill tone="info" size="sm">
              {formatPlatformName(channel.platform, t)}
            </StatusPill>
          )}
          <StatusPill tone={channelStatusTone(channel.status)} size="sm">
            {channelStatusLabel(t, channel.status)}
          </StatusPill>
          {!hasSections &&
            channel.rateMultiplier !== null &&
            channel.rateMultiplier > 0 && (
              <span className="lk-num text-[12px] font-semibold text-[var(--lk-ink-3)]">
                ×{formatMultiplier(channel.rateMultiplier)}
              </span>
            )}
        </div>
      </div>

      {channel.description && (
        <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
          {channel.description}
        </p>
      )}

      {hasSections ? (
        <div className="flex flex-col gap-2">
          {sections.map((section, secIdx) => (
            <ChannelPlatformBlock
              key={`${section.platform || "platform"}-${secIdx}`}
              section={section}
              groupRates={groupRates}
              copiedModel={copiedModel}
              onCopyModel={onCopyModel}
              onCreateKeyForGroup={onCreateKeyForGroup}
              fmtAmount={fmtAmount}
              serverTimezone={serverTimezone}
              serverUtcOffset={serverUtcOffset}
            />
          ))}
        </div>
      ) : (
        <>
          {uniqueGroups.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className="font-semibold text-[var(--lk-ink-3)]">
                {t("luchikey.pricing.channels.groupsLabel")}:
              </span>
              {uniqueGroups.map((grp) => (
                <span
                  key={grp.raw}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--lk-fill)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--lk-ink-2)]"
                >
                  <span>{grp.display}</span>
                  {onCreateKeyForGroup && grp.id > 0 && (
                    <button
                      type="button"
                      onClick={() => onCreateKeyForGroup(grp.id)}
                      aria-label={`${t("luchikey.pricing.channels.createKeyForGroup")}: ${grp.display}`}
                      className="ms-0.5 inline-flex items-center gap-0.5 rounded-full bg-[var(--lk-page)] px-1.5 py-px text-[10.5px] font-semibold text-[var(--lk-link)] hover:bg-[var(--lk-fill-hover)]"
                    >
                      <Plus aria-hidden="true" className="h-2.5 w-2.5" />
                      {t("luchikey.pricing.channels.createKeyForGroup")}
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}

          {uniqueModels.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[12px] font-semibold text-[var(--lk-ink-3)]">
                {t("luchikey.pricing.channels.modelsLabel")}:
              </span>
              {shownModels.map((model) => (
                <ModelChipButton
                  key={model}
                  name={model}
                  copied={copiedModel === model}
                  onCopy={onCopyModel}
                  fmtAmount={fmtAmount}
                />
              ))}
              {hiddenCount > 0 && (
                <button
                  type="button"
                  onClick={() => setExpanded(true)}
                  className="text-[11.5px] font-semibold text-[var(--lk-link)] hover:underline"
                >
                  {t("luchikey.pricing.channels.moreModels", {
                    count: hiddenCount,
                  })}
                </button>
              )}
              {expanded && uniqueModels.length > 8 && (
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  className="text-[11.5px] font-semibold text-[var(--lk-link)] hover:underline"
                >
                  {t("luchikey.pricing.channels.collapseModels")}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </article>
  );
});

const ChannelPlatformBlock = memo(function ChannelPlatformBlock({
  section,
  groupRates,
  copiedModel,
  onCopyModel,
  onCreateKeyForGroup,
  fmtAmount,
  serverTimezone,
  serverUtcOffset,
}: {
  section: AvailableChannelPlatformSection;
  groupRates?: RelayGroupRates;
  copiedModel: string | null;
  onCopyModel: (name: string) => void;
  onCreateKeyForGroup?: (groupId: number) => void;
  fmtAmount: (amount: number) => string;
  serverTimezone?: string;
  serverUtcOffset?: string;
}) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const modelItems = useMemo<AvailableChannelSupportedModel[]>(() => {
    if (section.supportedModels && section.supportedModels.length > 0) {
      return section.supportedModels;
    }
    return Array.from(new Set(section.models)).map((name) => ({
      name,
      platform: section.platform,
      pricing: null,
    }));
  }, [section.supportedModels, section.models, section.platform]);
  const shownModels = expanded ? modelItems : modelItems.slice(0, 8);
  const hiddenCount = modelItems.length - shownModels.length;

  return (
    <div className="lk-panel flex flex-col gap-2 rounded-[14px] px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {section.platform && (
          <StatusPill tone="info" size="sm">
            {formatPlatformName(section.platform, t)}
          </StatusPill>
        )}
        {section.groups.length > 0 && (
          <>
            <span className="text-[12px] font-semibold text-[var(--lk-ink-3)]">
              {t("luchikey.pricing.channels.groupsLabel")}:
            </span>
            {section.groups.map((group, gIdx) => {
              const displayName =
                formatLocalizedGroupName(group, i18n.language) || group.name;
              const personalRate =
                group.id > 0 ? groupRates?.[group.id] : undefined;
              const hasPersonal =
                personalRate !== undefined &&
                Number.isFinite(personalRate) &&
                personalRate >= 0 &&
                personalRate !== group.rateMultiplier;
              const effectiveRate = hasPersonal
                ? personalRate
                : group.rateMultiplier;
              const hasPeak =
                group.peakRateEnabled &&
                isValidPeakWindow(group.peakStart, group.peakEnd) &&
                group.peakRateMultiplier !== null;
              const isSubscription = group.subscriptionType !== "standard";

              return (
                <span
                  key={
                    group.id > 0 ? `g-${group.id}` : `g-${group.name}-${gIdx}`
                  }
                  className="lk-num inline-flex flex-wrap items-center gap-1 rounded-full bg-[var(--lk-fill)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--lk-ink-2)]"
                >
                  <span>{displayName}</span>
                  {effectiveRate !== null && effectiveRate >= 0 && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--lk-ink-3)]">
                      {hasPersonal &&
                        group.rateMultiplier !== null &&
                        group.rateMultiplier > 0 && (
                          <del className="opacity-60">
                            ×{formatMultiplier(group.rateMultiplier)}
                          </del>
                        )}
                      <span
                        className={
                          hasPersonal
                            ? "text-[var(--lk-status-ok-fg)]"
                            : undefined
                        }
                      >
                        ×{formatMultiplier(effectiveRate)}
                      </span>
                    </span>
                  )}
                  {group.isExclusive && (
                    <StatusPill tone="info" size="sm" dot={false}>
                      {t("luchikey.pricing.exclusiveTag")}
                    </StatusPill>
                  )}
                  {isSubscription && (
                    <StatusPill tone="cyan" size="sm" dot={false}>
                      {t("luchikey.pricing.subscriptionGroupTag")}
                    </StatusPill>
                  )}
                  {hasPeak && (
                    <StatusPill tone="warn" size="sm" dot={false}>
                      {t("luchikey.pricing.channels.peakBadge", {
                        start: group.peakStart,
                        end: group.peakEnd,
                        multiplier: formatMultiplier(
                          group.peakRateMultiplier as number,
                        ),
                      })}
                      {serverTimezone || serverUtcOffset
                        ? ` (${serverTimezone || serverUtcOffset})`
                        : ` (${t("luchikey.pricing.peakTimezoneUnknownShort", { defaultValue: "时区未配置" })})`}
                    </StatusPill>
                  )}
                  {onCreateKeyForGroup && group.id > 0 && (
                    <button
                      type="button"
                      onClick={() => onCreateKeyForGroup(group.id)}
                      aria-label={`${t("luchikey.pricing.channels.createKeyForGroup")}: ${displayName}`}
                      className="ms-0.5 inline-flex items-center gap-0.5 rounded-full bg-[var(--lk-page)] px-1.5 py-px text-[10.5px] font-semibold text-[var(--lk-link)] hover:bg-[var(--lk-fill-hover)]"
                    >
                      <Plus aria-hidden="true" className="h-2.5 w-2.5" />
                      {t("luchikey.pricing.channels.createKeyForGroup")}
                    </button>
                  )}
                </span>
              );
            })}
          </>
        )}
      </div>

      {modelItems.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12px] font-semibold text-[var(--lk-ink-3)]">
            {t("luchikey.pricing.channels.modelsLabel")}:
          </span>
          {shownModels.map((item) => (
            <ModelChipButton
              key={item.name}
              name={item.name}
              pricing={item.pricing}
              copied={copiedModel === item.name}
              onCopy={onCopyModel}
              fmtAmount={fmtAmount}
            />
          ))}
          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="text-[11.5px] font-semibold text-[var(--lk-link)] hover:underline"
            >
              {t("luchikey.pricing.channels.moreModels", {
                count: hiddenCount,
              })}
            </button>
          )}
          {expanded && modelItems.length > 8 && (
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="text-[11.5px] font-semibold text-[var(--lk-link)] hover:underline"
            >
              {t("luchikey.pricing.channels.collapseModels")}
            </button>
          )}
        </div>
      )}
    </div>
  );
});
