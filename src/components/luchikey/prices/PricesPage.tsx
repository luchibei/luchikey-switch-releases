import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
import { resolveBaseRate } from "@/lib/luchikey/modelPrice";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useGatewaySettings, useRelayGroups } from "../account/queries";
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
import { AvailableChannelsView } from "./AvailableChannelsView";
import { ByModelList } from "./ByModelList";
import { PriceDescription } from "./PriceDescription";
import { PriceFilters } from "./PriceFilters";
import { PriceGroupCard } from "./PriceGroupCard";
import { subscribePriceViewRequest, takePriceViewPayload } from "./priceIntent";
import { usePricePrefs } from "./pricePrefs";
import {
  buildGroupOptions,
  buildRateOptions,
  buildSearchText,
  isImageModel,
  rateKey,
} from "./priceSearch";

interface PricesPageProps {
  onNavigate: (page: GlobalPage) => void;
}

export function PricesPage({ onNavigate }: PricesPageProps) {
  const { t } = useTranslation();
  const { loading, signedIn, status, openLogin } = useRelayAccount();
  const currentOwner = signedIn ? (status?.user?.id ?? null) : null;
  const lastOwnerRef = useRef<number | null>(currentOwner);
  const publicSettingsQuery = useGatewaySettings(true);
  const publicSettings = publicSettingsQuery.data;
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
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [keyScope, setKeyScope] = useState<{
    groupIds: number[];
    keyName?: string;
  } | null>(null);
  const [copiedModel, setCopiedModel] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const prevOwner = lastOwnerRef.current;
    lastOwnerRef.current = currentOwner;
    const switchedAccount = prevOwner !== null && prevOwner !== currentOwner;
    if (!switchedAccount) return;
    setKeyScope(null);
    setSearch("");
    setPrefs({ platform: "all", groupId: "all", rate: "all" });
  }, [currentOwner, setPrefs]);

  useEffect(() => {
    const applyIntent = () => {
      const payload = takePriceViewPayload();
      if (!payload) return;
      if (payload.groupIds && payload.groupIds.length > 0) {
        setKeyScope({ groupIds: payload.groupIds, keyName: payload.keyName });
        setPrefs({
          mode: "byGroup",
          groupId: "all",
          rate: "all",
          imageOnly: false,
        });
      }
      if (payload.search !== undefined) {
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
    async (name: string) => {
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
    },
    [t],
  );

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

  const groupOptions = useMemo(
    () =>
      buildGroupOptions(
        scopedGroups,
        activePlatform,
        rate,
        groupRatesQuery.data,
        t,
      ),
    [scopedGroups, activePlatform, rate, groupRatesQuery.data, t],
  );

  const activeGroupId =
    groupId !== "all" && groupOptions.some((o) => o.id === groupId)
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
    rate !== "all" && rateOptions.some((o) => o.value === rate) ? rate : "all";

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

    if (mode === "byModel") {
      return (
        <ByModelList
          groups={facetGroups}
          filterFn={modelMatches}
          usdToCnyRate={pricingData?.usdToCnyRate ?? 0}
          currencyMeta={pricingData?.currency ?? null}
          groupRates={groupRatesQuery.data}
          bindableGroupIds={signedIn ? bindableGroupIds : undefined}
          serverTimezone={publicSettings?.serverTimezone}
          serverUtcOffset={publicSettings?.serverUtcOffset}
          performanceEnabled={performanceEnabled}
          copiedModel={copiedModel}
          onCopyModel={(name) => void handleCopyModel(name)}
        />
      );
    }

    return (
      <div className="flex flex-col gap-3">
        {visibleGroupBlocks.map(({ group, models }, idx) => (
          <PriceGroupCard
            key={group.id}
            group={group}
            models={models}
            usdToCnyRate={pricingData?.usdToCnyRate ?? 0}
            currencyMeta={pricingData?.currency ?? null}
            groupRates={groupRatesQuery.data}
            bindableGroupIds={signedIn ? bindableGroupIds : undefined}
            serverTimezone={publicSettings?.serverTimezone}
            serverUtcOffset={publicSettings?.serverUtcOffset}
            defaultExpanded={
              idx < 2 ||
              Boolean(
                queryLower || keyScope || activeGroupId !== "all" || imageOnly,
              )
            }
            forceExpanded={Boolean(
              queryLower || keyScope || activeGroupId !== "all" || imageOnly,
            )}
            performanceEnabled={performanceEnabled}
            copiedModel={copiedModel}
            onCopyModel={(name) => void handleCopyModel(name)}
            onCreateKeyForGroup={
              signedIn
                ? (gid) => {
                    requestCreateKey({ groupId: gid });
                    onNavigate("lkKeys");
                  }
                : undefined
            }
          />
        ))}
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
              activeQuery.isFetching ||
              (!signedIn && publicSettingsQuery.isFetching)
            }
            disabled={
              loading ||
              (!signedIn && !canShowPublicPlaza && !publicSettingsQuery.isError)
            }
            onClick={() => {
              void activeQuery.refetch();
              void publicSettingsQuery.refetch();
              if (signedIn) {
                void groupRatesQuery.refetch();
                void groupsQuery.refetch();
                if (canFetchDescription) {
                  void descriptionQuery.refetch();
                }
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
                    onPlatformChange={(next) => setPrefs({ platform: next })}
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

                  <p className="m-0 text-[11.5px] text-[var(--lk-ink-3)]">
                    {t("luchikey.pricing.parityNote")}
                  </p>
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
