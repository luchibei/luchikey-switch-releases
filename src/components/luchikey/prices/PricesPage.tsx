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
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import {
  formatMultiplier,
  normalizePriceCurrency,
  resolveBaseRate,
  type PriceDisplayCurrency,
} from "@/lib/luchikey/modelPrice";
import { groupPeakWindow } from "@/lib/luchikey/priceTiers";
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
import {
  loadPriceCurrencyOverride,
  loadPriceFavorites,
  savePriceCurrencyOverride,
  savePriceFavorites,
  usePricePrefs,
  type PriceBillingModeFilter,
  type PriceCurrencyOverride,
} from "./pricePrefs";
import {
  buildGroupOptions,
  buildRateOptions,
  buildSearchText,
  groupMatchesPlatform,
  isGroupImageModel,
  rateKey,
} from "./priceSearch";

interface PricesPageProps {
  onNavigate: (page: GlobalPage) => void;
}

export function PricesPage({ onNavigate }: PricesPageProps) {
  const { t, i18n } = useTranslation();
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
  // Wave 1 已将 `pricing.plaza` 升级为 `Access::OptionalUser`：登录态即便开启 `modelPlazaRequireAuth` 也可读取广场说明
  const canFetchDescription =
    signedIn && Boolean(publicSettings?.modelPlazaEnabled);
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
  // Wave 1 已将 `pricing.performance` 升级为 `Access::OptionalUser`，允许公开 V2 匿名读取 24h 性能
  const performanceEnabled =
    (signedIn || canShowPublicPlaza) &&
    pricingData?.mode === "v2" &&
    Boolean(pricingData?.performanceEnabled);

  const [prefs, setPrefs] = usePricePrefs();
  const { mode, platform, groupId, rate, imageOnly } = prefs;
  const tokenUnit = prefs.tokenUnit ?? "1M";
  const billingMode: PriceBillingModeFilter = prefs.billingMode ?? "all";
  const sortBy = prefs.sortBy ?? "default";
  const favoritesOnly = prefs.favoritesOnly ?? false;
  const [section, setSection] = useState<"pricing" | "channels">("pricing");
  const activeSection =
    signedIn && availableChannelsEnabled ? section : "pricing";
  const [currencyOverride, setCurrencyOverrideState] =
    useState<PriceCurrencyOverride>(() => loadPriceCurrencyOverride());
  const setCurrencyOverride = useCallback((next: PriceCurrencyOverride) => {
    setCurrencyOverrideState(next);
    savePriceCurrencyOverride(next);
  }, []);
  const [favoriteModels, setFavoriteModels] = useState<string[]>(() =>
    loadPriceFavorites(),
  );
  const favoriteSet = useMemo(() => new Set(favoriteModels), [favoriteModels]);
  const handleToggleFavorite = useCallback((modelName: string) => {
    setFavoriteModels((prev) => {
      const next = prev.includes(modelName)
        ? prev.filter((item) => item !== modelName)
        : [modelName, ...prev];
      savePriceFavorites(next);
      return next;
    });
  }, []);
  const [expandAllSignal, setExpandAllSignal] = useState<{
    seq: number;
    expanded: boolean;
  } | null>(null);
  const [allExpanded, setAllExpanded] = useState(false);
  const handleExpandAll = useCallback((expanded: boolean) => {
    setAllExpanded(expanded);
    setExpandAllSignal((prev) => ({ seq: (prev?.seq ?? 0) + 1, expanded }));
  }, []);
  const [now, setNow] = useState<Date>(() => new Date());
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
    : pricingData?.currency?.walletCurrency
      ? normalizePriceCurrency(pricingData.currency.walletCurrency)
      : "USD";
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
      billingMode: "all",
      favoritesOnly: false,
    });
  }, [currentOwner, setPrefs, setCurrencyOverride]);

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
      } else {
        if (payload.platform !== undefined) {
          setSection(payload.section ?? "pricing");
          setKeyScope(null);
          setPrefs({
            platform: payload.platform.trim().toLowerCase() || "all",
            groupId: "all",
          });
        }
        if (payload.search !== undefined) {
          setSection(payload.section ?? "pricing");
          setSearch(payload.search);
        }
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
  const handleCreateKeyWithModel = useCallback(
    (gid: number, modelName: string) => {
      requestCreateKey({ groupId: gid, allowedModels: [modelName] });
      onNavigate("lkKeys");
    },
    [onNavigate],
  );
  const createKeyForGroup = signedIn ? handleCreateKeyForGroup : undefined;
  const createKeyWithModel = signedIn ? handleCreateKeyWithModel : undefined;

  const bindableGroupIds = useMemo(
    () =>
      groupsQuery.data ? new Set(groupsQuery.data.map((g) => g.id)) : undefined,
    [groupsQuery.data],
  );

  const allGroups = useMemo(
    () => pricingData?.groups ?? [],
    [pricingData?.groups],
  );
  const hasPeakRateGroups = useMemo(
    () =>
      allGroups.some(
        (g) =>
          groupPeakWindow(g) !== null ||
          g.models.some((m) => (m.timePricing?.periods.length ?? 0) > 0),
      ),
    [allGroups],
  );
  useEffect(() => {
    if (!hasPeakRateGroups) return;
    let timer: number | null = null;
    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const start = () => {
      if (
        timer !== null ||
        (typeof document !== "undefined" && document.hidden)
      ) {
        return;
      }
      timer = window.setInterval(() => {
        setNow(new Date());
      }, 60_000);
    };
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        stop();
      } else {
        setNow(new Date());
        start();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [hasPeakRateGroups]);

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
        i18n.language,
      ),
    [
      scopedGroups,
      activePlatform,
      validatedRate,
      groupRatesQuery.data,
      t,
      i18n.language,
    ],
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
    () =>
      scopedGroups.some((g) => g.models.some((m) => isGroupImageModel(g, m))),
    [scopedGroups],
  );

  const availableBillingModes = useMemo<PriceBillingModeFilter[]>(() => {
    const order: PriceBillingModeFilter[] = [
      "token",
      "per_request",
      "image",
      "video",
    ];
    const present = new Set<string>();
    for (const g of scopedGroups) {
      for (const m of g.models) {
        if (m.pricing?.billingMode) present.add(m.pricing.billingMode);
      }
    }
    return order.filter((m) => present.has(m));
  }, [scopedGroups]);

  const activeBillingMode: PriceBillingModeFilter =
    billingMode === "all" || availableBillingModes.includes(billingMode)
      ? billingMode
      : "all";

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
        modelMap.set(model, buildSearchText(group, model, t, i18n.language));
      }
      map.set(group, modelMap);
    }
    return map;
  }, [allGroups, t, i18n.language]);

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
      if (imageOnly && !isGroupImageModel(group, model)) {
        return false;
      }
      if (
        activeBillingMode !== "all" &&
        model.pricing?.billingMode !== activeBillingMode
      ) {
        return false;
      }
      if (favoritesOnly && !favoriteSet.has(model.name)) {
        return false;
      }
      if (queryLower) {
        const indexed =
          searchIndex.get(group)?.get(model) ??
          buildSearchText(group, model, t, i18n.language);
        if (!indexed.includes(queryLower)) {
          return false;
        }
      }
      return true;
    },
    [
      activePlatform,
      imageOnly,
      activeBillingMode,
      favoritesOnly,
      favoriteSet,
      queryLower,
      searchIndex,
      t,
      i18n.language,
    ],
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
      .map((id) => {
        const g = allGroups.find((item) => item.id === id);
        return g
          ? formatLocalizedGroupName(g, i18n.language) || g.name
          : `#${id}`;
      })
      .join(" / ");
    return { keyName: keyScope.keyName, groupsText: names };
  }, [keyScope, allGroups, i18n.language]);

  const hasActiveFilters =
    activePlatform !== "all" ||
    activeGroupId !== "all" ||
    activeRate !== "all" ||
    activeBillingMode !== "all" ||
    imageOnly ||
    favoritesOnly ||
    Boolean(search.trim()) ||
    Boolean(keyScope);

  const resetFilters = () => {
    setPrefs({
      platform: "all",
      groupId: "all",
      rate: "all",
      billingMode: "all",
      imageOnly: false,
      favoritesOnly: false,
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
            {hasActiveFilters
              ? t("luchikey.pricing.emptyFilter")
              : t("luchikey.pricing.emptyNoModels", {
                  defaultValue: "当前分组暂无可展示的模型",
                })}
          </p>
          {hasActiveFilters && (
            <PillButton size="sm" variant="outline" onClick={resetFilters}>
              {t("luchikey.pricing.resetFilters")}
            </PillButton>
          )}
        </div>
      );
    }

    const forceExpandKey = `${queryLower}|${keyScope ? keyScope.groupIds.join(",") : ""}|${activeGroupId}|${imageOnly ? 1 : 0}|${favoritesOnly ? 1 : 0}|${activeBillingMode}`;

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
          now={now}
          tokenUnit={tokenUnit}
          sortBy={sortBy}
          performanceEnabled={performanceEnabled}
          favorites={favoriteSet}
          onToggleFavorite={handleToggleFavorite}
          copiedModel={copiedModel}
          onCopyModel={handleCopyModel}
          onCreateKeyForGroup={createKeyForGroup}
          onCreateKeyWithModel={createKeyWithModel}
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
              now={now}
              tokenUnit={tokenUnit}
              sortBy={sortBy}
              defaultExpanded={
                idx < 2 ||
                Boolean(
                  queryLower ||
                    keyScope ||
                    activeGroupId !== "all" ||
                    imageOnly ||
                    favoritesOnly,
                )
              }
              forceExpanded={Boolean(
                queryLower ||
                  keyScope ||
                  activeGroupId !== "all" ||
                  imageOnly ||
                  favoritesOnly,
              )}
              forceExpandKey={forceExpandKey}
              expandAllSignal={expandAllSignal}
              performanceEnabled={performanceEnabled}
              favorites={favoriteSet}
              onToggleFavorite={handleToggleFavorite}
              copiedModel={groupCopiedModel}
              onCopyModel={handleCopyModel}
              onCreateKeyForGroup={createKeyForGroup}
              onCreateKeyWithModel={createKeyWithModel}
            />
          );
        })}
      </div>
    );
  };

  return (
    <>
      <SheetHeader
        className="px-[30px] pt-5"
        icon={Tags}
        tone="cyan"
        title={t("luchikey.pricing.title")}
        subtitle={
          signedIn
            ? t("luchikey.pricing.subtitle")
            : t("luchikey.pricing.plazaSubtitle")
        }
        titleAddon={
          signedIn && availableChannelsEnabled ? (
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
          ) : undefined
        }
        actions={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {activeSection === "pricing" &&
              (signedIn || canShowPublicPlaza) &&
              pricingData &&
              canToggleCurrency && (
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
          </div>
        }
      />

      <div
        id="main-content"
        className="lk-page-scroll min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="flex flex-col gap-3 pb-8 pe-[22px] ps-[30px] pt-3.5">
          {signedIn && activeSection === "channels" ? (
            <AvailableChannelsView
              signedIn={signedIn}
              onCreateKeyForGroup={createKeyForGroup}
              currencyMeta={pricingData?.currency ?? null}
              displayCurrency={activeDisplayCurrency}
              usdToCnyRate={usdToCnyRate}
              serverTimezone={publicSettings?.serverTimezone}
              serverUtcOffset={publicSettings?.serverUtcOffset}
            />
          ) : (
            <>
              {canShowPublicPlaza && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[var(--lk-notice-bg)] px-4 py-2 text-[12.5px] text-[var(--lk-ink-2)]">
                  <div className="flex min-w-0 flex-[1_1_220px] items-center gap-2">
                    <Tags className="h-4 w-4 shrink-0 text-[var(--lk-link)]" />
                    <span className="min-w-0">
                      {t("luchikey.pricing.plazaNotice")}
                    </span>
                  </div>
                  <PillButton
                    size="sm"
                    className="shrink-0"
                    onClick={() => openLogin()}
                  >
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
                    billingMode={activeBillingMode}
                    onBillingModeChange={(next) =>
                      setPrefs({ billingMode: next })
                    }
                    availableBillingModes={availableBillingModes}
                    sortBy={sortBy}
                    onSortByChange={(next) => setPrefs({ sortBy: next })}
                    tokenUnit={tokenUnit}
                    onTokenUnitChange={(next) => setPrefs({ tokenUnit: next })}
                    favoritesCount={favoriteModels.length}
                    favoritesOnly={favoritesOnly}
                    onFavoritesOnlyChange={(next) =>
                      setPrefs({ favoritesOnly: next })
                    }
                    onExpandAll={handleExpandAll}
                    allExpanded={allExpanded}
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
                    {(() => {
                      const currencyMeta = pricingData.currency;
                      const walletCurrency: PriceDisplayCurrency =
                        currencyMeta?.walletCurrency
                          ? normalizePriceCurrency(currencyMeta.walletCurrency)
                          : activeDisplayCurrency;
                      const walletUnitValue =
                        currencyMeta?.walletUnitValue &&
                        currencyMeta.walletUnitValue > 0
                          ? currencyMeta.walletUnitValue
                          : 1;
                      const defaultedSuffix = pricingData.usdToCnyRateDefaulted
                        ? t("luchikey.pricing.currencyRateDefaultedSuffix")
                        : "";
                      if (
                        walletCurrency === "USD" &&
                        activeDisplayCurrency === "USD" &&
                        walletUnitValue === 1
                      ) {
                        return t("luchikey.pricing.currencyUsdPlainNote");
                      }
                      if (
                        walletCurrency === "CNY" &&
                        activeDisplayCurrency === "CNY" &&
                        walletUnitValue === 1
                      ) {
                        return t("luchikey.pricing.parityNote");
                      }
                      if (walletCurrency === activeDisplayCurrency) {
                        return t("luchikey.pricing.currencyCustomWalletNote", {
                          value: formatMultiplier(walletUnitValue),
                          currency: walletCurrency,
                        });
                      }
                      if (canToggleCurrency) {
                        if (
                          walletCurrency === "CNY" &&
                          activeDisplayCurrency === "USD" &&
                          walletUnitValue === 1
                        ) {
                          return (
                            t("luchikey.pricing.currencyUsdNote", {
                              rate: formatMultiplier(usdToCnyRate),
                            }) + defaultedSuffix
                          );
                        }
                        return (
                          t("luchikey.pricing.currencyCrossNote", {
                            walletValue: formatMultiplier(walletUnitValue),
                            walletCurrency,
                            customerCurrency: activeDisplayCurrency,
                            rate: formatMultiplier(usdToCnyRate),
                          }) + defaultedSuffix
                        );
                      }
                      return t("luchikey.pricing.currencyUsdPlainNote");
                    })()}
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
