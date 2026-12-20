import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { RefreshCw, Tags } from "lucide-react";
import {
  PillButton,
  SegmentedSwitch,
  SheetHeader,
} from "@/components/luchikey/kit";
import type { PricingGroup, PricingModel } from "@/lib/api/relayPricing";
import { isRelayError } from "@/lib/api/relayAccount";
import { copyText } from "@/lib/clipboard";
import type { GlobalPage } from "@/lib/navigation";
import {
  formatMultiplier,
  normalizePriceCurrency,
  resolveBaseRate,
  type PriceDisplayCurrency,
} from "@/lib/luchikey/modelPrice";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  relayQueryKeys,
  useGatewaySettings,
  useRelayGroups,
} from "../account/queries";
import {
  useGroupRates,
  useModelPlaza,
  useModelPricing,
  usePricingDescription,
} from "../account/pricingQueries";
import { requestCreateKey } from "../keys/createKeyIntent";
import { useContactSupport } from "../support/contact/ContactCenter";
import { ContactSupportLink } from "../support/contact/ContactSupportLink";
import { useTopUpState } from "../wallet/payment/useTopUpState";
import {
  AVAILABLE_CHANNELS_QUERY_KEY,
  AvailableChannelsView,
} from "./AvailableChannelsView";
import { ByModelList } from "./ByModelList";
import { PRICING_PERFORMANCE_QUERY_PREFIX } from "./GroupPerformanceStrip";
import { PriceDescription } from "./PriceDescription";
import { PriceFilters } from "./PriceFilters";
import { PriceGroupCard } from "./PriceGroupCard";
import { subscribePriceViewRequest, takePriceViewPayload } from "./priceIntent";
import { usePricePrefs } from "./pricePrefs";
import {
  buildGroupOptions,
  buildRateOptions,
  buildSearchText,
  groupMatchesPlatform,
  isImageModel,
  rateKey,
} from "./priceSearch";

interface PricesPageProps {
  onNavigate: (page: GlobalPage) => void;
}

export function PricesPage({ onNavigate }: PricesPageProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { loading, signedIn, status, openLogin } = useRelayAccount();
  const currentOwner = signedIn ? (status?.user?.id ?? null) : null;
  const lastOwnerRef = useRef<number | null>(currentOwner);
  const publicSettingsQuery = useGatewaySettings(true);
  const publicSettings = publicSettingsQuery.data;
  const channelsFetching = useIsFetching({
    queryKey: AVAILABLE_CHANNELS_QUERY_KEY,
  });
  const perfFetching = useIsFetching({
    queryKey: PRICING_PERFORMANCE_QUERY_PREFIX,
  });
  // 网关关了在线支付：订阅也买不了，不给「开通订阅」（钩子不能放进 && 后面按条件调）
  const paymentOff = useTopUpState() === "paymentOff";
  const canBuySubscription =
    Boolean(publicSettings?.subscriptionEnabled) && !paymentOff;

  const canShowPublicPlaza =
    !signedIn &&
    Boolean(publicSettings?.modelPlazaEnabled) &&
    !publicSettings?.modelPlazaRequireAuth;

  const contact = useContactSupport();
  const canFetchDescription =
    signedIn &&
    Boolean(publicSettings?.modelPlazaEnabled) &&
    !publicSettings?.modelPlazaRequireAuth;
  const pricingQuery = useModelPricing(signedIn);
  const plazaQuery = useModelPlaza(canShowPublicPlaza);
  const descriptionQuery = usePricingDescription(canFetchDescription);
  const groupsQuery = useRelayGroups();
  const groupRatesQuery = useGroupRates(signedIn);

  const activeQuery = signedIn ? pricingQuery : plazaQuery;
  const pricingData = activeQuery.data;
  const availableChannelsEnabled = Boolean(
    publicSettings?.availableChannelsEnabled,
  );
  const performanceEnabled =
    signedIn &&
    pricingData?.mode === "v2" &&
    Boolean(pricingData?.performanceEnabled);

  const [prefs, setPrefs] = usePricePrefs();
  const { mode, platform, groupId, rate, imageOnly } = prefs;
  const [section, setSection] = useState<"pricing" | "channels">("pricing");
  const activeSection = availableChannelsEnabled ? section : "pricing";
  const [currencyOverride, setCurrencyOverride] = useState<
    "auto" | PriceDisplayCurrency
  >("auto");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [keyScope, setKeyScope] = useState<{
    groupIds: number[];
    keyName?: string;
  } | null>(null);
  const [copiedModel, setCopiedModel] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const usdToCnyRate = pricingData?.usdToCnyRate ?? 0;
  const canToggleCurrency = Number.isFinite(usdToCnyRate) && usdToCnyRate > 0;
  const defaultDisplayCurrency: PriceDisplayCurrency = pricingData?.currency
    ?.customerCurrency
    ? normalizePriceCurrency(pricingData.currency.customerCurrency)
    : "CNY";
  const activeDisplayCurrency: PriceDisplayCurrency =
    canToggleCurrency && currencyOverride !== "auto"
      ? currencyOverride
      : defaultDisplayCurrency;

  useEffect(() => {
    const prevOwner = lastOwnerRef.current;
    lastOwnerRef.current = currentOwner;
    const switchedAccount = prevOwner !== null && prevOwner !== currentOwner;
    if (!switchedAccount) return;
    setKeyScope(null);
    setSearch("");
    setSection("pricing");
    setCurrencyOverride("auto");
    setPrefs({
      platform: "all",
      groupId: "all",
      rate: "all",
      imageOnly: false,
    });
  }, [currentOwner, setPrefs]);

  useEffect(() => {
    const applyIntent = () => {
      const payload = takePriceViewPayload();
      if (!payload) return;
      if (payload.section) {
        setSection(payload.section);
      }
      if (payload.groupIds && payload.groupIds.length > 0) {
        setSection(payload.section ?? "pricing");
        setKeyScope({ groupIds: payload.groupIds, keyName: payload.keyName });
        setPrefs({
          mode: "byGroup",
          platform: "all",
          groupId: "all",
          rate: "all",
          imageOnly: false,
        });
        setSearch(payload.search ?? "");
      } else if (payload.search !== undefined) {
        setSection(payload.section ?? "pricing");
        setSearch(payload.search);
      }
    };
    applyIntent();
    return subscribePriceViewRequest(applyIntent);
  }, [setPrefs]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const handleCopyModel = useCallback(
    (name: string) => {
      void (async () => {
        try {
          await copyText(name);
          setCopiedModel(name);
          toast.success(t("luchikey.pricing.copiedModelId", { name }));
          if (copyTimerRef.current !== null)
            window.clearTimeout(copyTimerRef.current);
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

  const handleCreateKeyForGroup = useCallback(
    (gid: number) => {
      requestCreateKey({ groupId: gid });
      onNavigate("lkKeys");
    },
    [onNavigate],
  );
  const createKeyForGroup = signedIn ? handleCreateKeyForGroup : undefined;

  const bindableGroupIds = useMemo(
    () =>
      groupsQuery.data ? new Set(groupsQuery.data.map((g) => g.id)) : undefined,
    [groupsQuery.data],
  );

  const allGroups = useMemo(
    () => pricingData?.groups ?? [],
    [pricingData?.groups],
  );

  const platforms = useMemo(() => {
    const set = new Set<string>();
    for (const g of allGroups) {
      const gp = (g.platform ?? "").trim().toLowerCase();
      if (gp) set.add(gp);
      for (const m of g.models) {
        const mp = (m.platform ?? "").trim().toLowerCase();
        if (mp) set.add(mp);
      }
    }
    return Array.from(set).sort();
  }, [allGroups]);

  const activePlatform =
    platform === "all" || platforms.includes(platform) ? platform : "all";

  const scopedGroups = useMemo(() => {
    if (!keyScope) return allGroups;
    const wanted = new Set(keyScope.groupIds);
    return allGroups.filter((g) => wanted.has(g.id));
  }, [allGroups, keyScope]);

  const platformRateOptions = useMemo(
    () =>
      buildRateOptions(
        scopedGroups,
        activePlatform,
        "all",
        groupRatesQuery.data,
      ),
    [scopedGroups, activePlatform, groupRatesQuery.data],
  );

  const validatedRate =
    rate !== "all" && platformRateOptions.some((o) => o.value === rate)
      ? rate
      : "all";

  const groupOptions = useMemo(
    () =>
      buildGroupOptions(
        scopedGroups,
        activePlatform,
        validatedRate,
        groupRatesQuery.data,
        t,
      ),
    [scopedGroups, activePlatform, validatedRate, groupRatesQuery.data, t],
  );

  const activeGroupId =
    groupId !== "all" &&
    groupOptions.some((o) => o.id === groupId && !o.disabled)
      ? groupId
      : "all";

  const rateOptions = useMemo(
    () =>
      buildRateOptions(
        scopedGroups,
        activePlatform,
        activeGroupId,
        groupRatesQuery.data,
      ),
    [scopedGroups, activePlatform, activeGroupId, groupRatesQuery.data],
  );

  const activeRate =
    validatedRate !== "all" &&
    rateOptions.some((o) => o.value === validatedRate && !o.disabled)
      ? validatedRate
      : "all";

  const handlePlatformChange = useCallback(
    (nextPlatform: string) => {
      const nextPlatformGroups = scopedGroups.filter((g) =>
        groupMatchesPlatform(g, nextPlatform),
      );
      const keepGroup =
        groupId !== "all" && nextPlatformGroups.some((g) => g.id === groupId);
      const nextRates = new Set(
        nextPlatformGroups.map((g) =>
          rateKey(resolveBaseRate(g, groupRatesQuery.data)),
        ),
      );
      const keepRate = rate !== "all" && nextRates.has(rate);
      setPrefs({
        platform: nextPlatform,
        groupId: keepGroup ? groupId : "all",
        rate: keepRate ? rate : "all",
      });
    },
    [scopedGroups, groupId, rate, groupRatesQuery.data, setPrefs],
  );

  const hasImageModels = useMemo(
    () => scopedGroups.some((g) => g.models.some(isImageModel)),
    [scopedGroups],
  );

  const facetGroups = useMemo(
    () =>
      scopedGroups.filter((g) => {
        if (activeGroupId !== "all" && g.id !== activeGroupId) return false;
        if (
          activeRate !== "all" &&
          rateKey(resolveBaseRate(g, groupRatesQuery.data)) !== activeRate
        ) {
          return false;
        }
        return true;
      }),
    [scopedGroups, activeGroupId, activeRate, groupRatesQuery.data],
  );

  const searchIndex = useMemo(() => {
    const map = new Map<PricingGroup, WeakMap<PricingModel, string>>();
    for (const group of allGroups) {
      const modelMap = new WeakMap<PricingModel, string>();
      for (const model of group.models) {
        modelMap.set(model, buildSearchText(group, model, t));
      }
      map.set(group, modelMap);
    }
    return map;
  }, [allGroups, t]);

  const queryLower = deferredSearch.trim().toLowerCase();
  const modelMatches = useCallback(
    (group: PricingGroup, model: PricingModel) => {
      if (activePlatform !== "all") {
        const effectivePlatform = (model.platform || group.platform || "")
          .trim()
          .toLowerCase();
        const groupPlatform = (group.platform ?? "").trim().toLowerCase();
        if (
          effectivePlatform !== activePlatform &&
          groupPlatform !== activePlatform
        ) {
          return false;
        }
      }
      if (imageOnly && !isImageModel(model)) {
        return false;
      }
      if (queryLower) {
        const indexed =
          searchIndex.get(group)?.get(model) ?? buildSearchText(group, model, t);
        if (!indexed.includes(queryLower)) {
          return false;
        }
      }
      return true;
    },
    [activePlatform, imageOnly, queryLower, searchIndex, t],
  );

  const visibleGroupBlocks = useMemo(
    () =>
      facetGroups
        .map((group) => ({
          group,
          models: group.models.filter((m) => modelMatches(group, m)),
        }))
        .filter((item) => item.models.length > 0),
    [facetGroups, modelMatches],
  );

  const keyScopeDisplay = useMemo(() => {
    if (!keyScope) return null;
    const names = keyScope.groupIds
      .map((id) => allGroups.find((g) => g.id === id)?.name ?? `#${id}`)
      .join(" / ");
    return { keyName: keyScope.keyName, groupsText: names };
  }, [keyScope, allGroups]);

  const hasActiveFilters =
    activePlatform !== "all" ||
    activeGroupId !== "all" ||
    activeRate !== "all" ||
    imageOnly ||
    Boolean(search.trim()) ||
    Boolean(keyScope);

  const resetFilters = () => {
    setPrefs({
      platform: "all",
      groupId: "all",
      rate: "all",
      imageOnly: false,
    });
    setSearch("");
    setKeyScope(null);
  };

  const renderState = () => {
    if (
      loading ||
      (!signedIn && publicSettingsQuery.isLoading && !publicSettings)
    ) {
      return (
        <div className="flex flex-col gap-3">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="lk-row h-28 rounded-[22px] bg-[var(--lk-fill)] p-4 motion-safe:animate-pulse"
            />
          ))}
        </div>
      );
    }

    if (!signedIn && publicSettingsQuery.isError && !publicSettings) {
      return (
        <div className="lk-row flex flex-col items-start gap-3 rounded-[22px] p-5">
          <p className="m-0 text-[13.5px] font-medium text-[var(--lk-ink-1)]">
            {t("luchikey.pricing.errors.loadFailed", {
              error: relayErrorMessage(t, publicSettingsQuery.error),
            })}
          </p>
          <PillButton
            size="sm"
            variant="outline"
            loading={publicSettingsQuery.isFetching}
            onClick={() => void publicSettingsQuery.refetch()}
          >
            {t("luchikey.pricing.refresh")}
          </PillButton>
        </div>
      );
    }

    if (!signedIn && !canShowPublicPlaza) {
      return (
        <div className="lk-row flex flex-col items-start gap-3 rounded-[22px] p-6">
          <div className="text-[15px] font-bold text-[var(--lk-ink-1)]">
            {t("luchikey.pricing.goSignInTitle")}
          </div>
          <PillButton onClick={() => openLogin()}>
            {t("luchikey.pricing.goSignInButton")}
          </PillButton>
        </div>
      );
    }

    if (activeQuery.isLoading && !pricingData) {
      return (
        <div className="flex flex-col gap-3">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="lk-row h-28 rounded-[22px] bg-[var(--lk-fill)] p-4 motion-safe:animate-pulse"
            />
          ))}
        </div>
      );
    }

    if (activeQuery.isError && !pricingData) {
      const backendOnly =
        isRelayError(activeQuery.error) &&
        activeQuery.error.reason === "BACKEND_MODE_ADMIN_ONLY";
      return (
        <div className="lk-row flex flex-col items-start gap-3 rounded-[22px] p-5">
          <p className="m-0 text-[13.5px] font-medium text-[var(--lk-ink-1)]">
            {backendOnly
              ? t("luchikey.pricing.errors.backendOnly")
              : t("luchikey.pricing.errors.loadFailed", {
                  error: relayErrorMessage(t, activeQuery.error),
                })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <PillButton
              size="sm"
              variant="outline"
              loading={activeQuery.isFetching}
              onClick={() => void activeQuery.refetch()}
            >
              {t("luchikey.pricing.refresh")}
            </PillButton>
            <ContactSupportLink
              topic={t("luchikey.contact.topics.pricesFailed")}
              detail={
                backendOnly
                  ? undefined
                  : relayErrorMessage(t, activeQuery.error)
              }
            />
          </div>
        </div>
      );
    }

    if (allGroups.length === 0) {
      return (
        <div className="lk-row flex flex-col items-start gap-3 rounded-[22px] p-5">
          <p className="m-0 text-[13.5px] text-[var(--lk-ink-2)]">
            {t("luchikey.pricing.emptyGroups")}
          </p>
          <div className="flex flex-wrap gap-2">
            {canBuySubscription && (
              <PillButton size="sm" onClick={() => onNavigate("lkWallet")}>
                {t("luchikey.pricing.openSubscriptions")}
              </PillButton>
            )}
            <PillButton
              size="sm"
              variant="outline"
              aria-haspopup="dialog"
              onClick={() =>
                contact.open({ topic: t("luchikey.contact.topics.noGroups") })
              }
            >
              {t("luchikey.pricing.contactSupport")}
            </PillButton>
          </div>
        </div>
      );
    }

    if (keyScope && scopedGroups.length === 0) {
      return (
        <div className="lk-row flex flex-col items-start gap-3 rounded-[22px] p-5">
          <p className="m-0 text-[13.5px] text-[var(--lk-ink-2)]">
            {t("luchikey.pricing.keyScopeEmpty")}
          </p>
          <PillButton size="sm" variant="outline" onClick={resetFilters}>
            {t("luchikey.pricing.resetFilters")}
          </PillButton>
        </div>
      );
    }

    if (visibleGroupBlocks.length === 0) {
      return (
        <div className="lk-row flex flex-col items-start gap-3 rounded-[22px] p-5">
          <p className="m-0 text-[13.5px] text-[var(--lk-ink-2)]">
            {t("luchikey.pricing.emptyFilter")}
          </p>
          <PillButton size="sm" variant="outline" onClick={resetFilters}>
            {t("luchikey.pricing.resetFilters")}
          </PillButton>
        </div>
      );
    }

    const forceExpandKey = `${queryLower}|${keyScope ? keyScope.groupIds.join(",") : ""}|${activeGroupId}|${imageOnly ? 1 : 0}`;

    if (mode === "byModel") {
      return (
        <ByModelList
          groups={facetGroups}
          filterFn={modelMatches}
          usdToCnyRate={usdToCnyRate}
          currencyMeta={pricingData?.currency ?? null}
          displayCurrency={activeDisplayCurrency}
          groupRates={groupRatesQuery.data}
          bindableGroupIds={signedIn ? bindableGroupIds : undefined}
          serverTimezone={publicSettings?.serverTimezone}
          serverUtcOffset={publicSettings?.serverUtcOffset}
          performanceEnabled={performanceEnabled}
          copiedModel={copiedModel}
          onCopyModel={handleCopyModel}
          onCreateKeyForGroup={createKeyForGroup}
        />
      );
    }

    return (
      <div className="flex flex-col gap-3">
        {visibleGroupBlocks.map(({ group, models }, idx) => {
          const groupCopiedModel =
            copiedModel !== null && models.some((m) => m.name === copiedModel)
              ? copiedModel
              : null;
          return (
            <PriceGroupCard
              key={group.id}
              group={group}
              models={models}
              usdToCnyRate={usdToCnyRate}
              currencyMeta={pricingData?.currency ?? null}
              displayCurrency={activeDisplayCurrency}
              groupRates={groupRatesQuery.data}
              bindableGroupIds={signedIn ? bindableGroupIds : undefined}
              serverTimezone={publicSettings?.serverTimezone}
              serverUtcOffset={publicSettings?.serverUtcOffset}
              defaultExpanded={
                idx < 2 ||
                Boolean(
                  queryLower ||
                    keyScope ||
                    activeGroupId !== "all" ||
                    imageOnly,
                )
              }
              forceExpanded={Boolean(
                queryLower || keyScope || activeGroupId !== "all" || imageOnly,
              )}
              forceExpandKey={forceExpandKey}
              performanceEnabled={performanceEnabled}
              copiedModel={groupCopiedModel}
              onCopyModel={handleCopyModel}
              onCreateKeyForGroup={createKeyForGroup}
            />
          );
        })}
      </div>
    );
  };

  return (
    <>
      <SheetHeader
        className="px-[30px] pt-6"
        icon={Tags}
        tone="cyan"
        title={t("luchikey.pricing.title")}
        subtitle={
          signedIn
            ? t("luchikey.pricing.subtitle")
            : t("luchikey.pricing.plazaSubtitle")
        }
        actions={
          <PillButton
            size="md"
            variant="muted"
            icon={RefreshCw}
            loading={
              activeSection === "channels"
                ? channelsFetching > 0 || publicSettingsQuery.isFetching
                : activeQuery.isFetching ||
                  perfFetching > 0 ||
                  (!signedIn && publicSettingsQuery.isFetching)
            }
            disabled={
              loading ||
              (activeSection !== "channels" &&
                !signedIn &&
                !canShowPublicPlaza &&
                !publicSettingsQuery.isError)
            }
            onClick={() => {
              void publicSettingsQuery.refetch();
              if (activeSection === "channels") {
                void queryClient.invalidateQueries({
                  queryKey: AVAILABLE_CHANNELS_QUERY_KEY,
                });
                return;
              }
              void queryClient.invalidateQueries({
                queryKey: relayQueryKeys.pricing,
              });
              if (signedIn) {
                void groupRatesQuery.refetch();
                void groupsQuery.refetch();
              }
            }}
          >
            {t("luchikey.pricing.refresh")}
          </PillButton>
        }
      />

      <div
        id="main-content"
        className="lk-page-scroll min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="flex flex-col gap-4 pb-8 pe-[22px] ps-[30px] pt-[18px]">
          {signedIn && availableChannelsEnabled && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedSwitch<"pricing" | "channels">
                ariaLabel={t("luchikey.pricing.sectionLabel")}
                value={activeSection}
                onChange={setSection}
                options={[
                  {
                    value: "pricing",
                    label: t("luchikey.pricing.sectionPricing"),
                  },
                  {
                    value: "channels",
                    label: t("luchikey.pricing.sectionChannels"),
                  },
                ]}
              />
            </div>
          )}

          {signedIn && activeSection === "channels" ? (
            <AvailableChannelsView signedIn={signedIn} />
          ) : (
            <>
              {canShowPublicPlaza && (
                <div className="flex items-center justify-between gap-3 rounded-2xl bg-[var(--lk-notice-bg)] px-4 py-2.5 text-[12.5px] text-[var(--lk-ink-2)]">
                  <div className="flex items-center gap-2">
                    <Tags className="h-4 w-4 shrink-0 text-[var(--lk-link)]" />
                    <span>{t("luchikey.pricing.plazaNotice")}</span>
                  </div>
                  <PillButton size="sm" onClick={() => openLogin()}>
                    {t("luchikey.pricing.goSignInButton")}
                  </PillButton>
                </div>
              )}

              <PriceDescription
                text={
                  signedIn
                    ? descriptionQuery.data ||
                      pricingQuery.data?.description ||
                      ""
                    : (plazaQuery.data?.description ?? "")
                }
              />

              {activeQuery.isError && pricingData && (
                <div className="rounded-2xl bg-[var(--lk-status-warn-bg)] px-4 py-2 text-[12.5px] text-[var(--lk-status-warn-fg)]">
                  {t("luchikey.pricing.staleBanner")}
                </div>
              )}

              {(signedIn || canShowPublicPlaza) && pricingData && (
                <>
                  <PriceFilters
                    mode={mode}
                    onModeChange={(next) => setPrefs({ mode: next })}
                    platforms={platforms}
                    platform={activePlatform}
                    onPlatformChange={handlePlatformChange}
                    groupOptions={groupOptions}
                    groupId={activeGroupId}
                    onGroupIdChange={(next) => setPrefs({ groupId: next })}
                    rateOptions={rateOptions}
                    rate={activeRate}
                    onRateChange={(next) => setPrefs({ rate: next })}
                    hasImageModels={hasImageModels}
                    imageOnly={imageOnly}
                    onImageOnlyChange={(next) => setPrefs({ imageOnly: next })}
                    hasActiveFilters={hasActiveFilters}
                    onResetFilters={resetFilters}
                    search={search}
                    onSearchChange={setSearch}
                    keyScope={keyScopeDisplay}
                    onClearKeyScope={
                      keyScope ? () => setKeyScope(null) : undefined
                    }
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="m-0 text-[11.5px] text-[var(--lk-ink-3)]">
                      {activeDisplayCurrency === "USD" && canToggleCurrency
                        ? t("luchikey.pricing.currencyUsdNote", {
                            rate: formatMultiplier(usdToCnyRate),
                            defaultValue:
                              "当前按参考汇率 1 USD ≈ {{rate}} CNY 换算为美元展示；官方参考价保持官方原价，实际扣费以用量记录为准",
                          })
                        : t("luchikey.pricing.parityNote")}
                    </p>
                    {canToggleCurrency && (
                      <div data-testid="lk-pricing-currency-toggle">
                        <SegmentedSwitch<PriceDisplayCurrency>
                          ariaLabel={t("luchikey.pricing.currencyToggleLabel", {
                            defaultValue: "价格显示币种",
                          })}
                          value={activeDisplayCurrency}
                          onChange={setCurrencyOverride}
                          options={[
                            { value: "CNY", label: "¥ CNY" },
                            { value: "USD", label: "$ USD" },
                          ]}
                        />
                      </div>
                    )}
                  </div>
                </>
              )}

              {renderState()}
            </>
          )}
        </div>
      </div>
    </>
  );
}
