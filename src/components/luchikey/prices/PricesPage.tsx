import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Tags } from "lucide-react";
import { PillButton, SheetHeader } from "@/components/luchikey/kit";
import type { PricingGroup, PricingModel } from "@/lib/api/relayPricing";
import { isRelayError } from "@/lib/api/relayAccount";
import { copyText } from "@/lib/clipboard";
import type { GlobalPage } from "@/lib/navigation";
import {
  canConvertCurrency,
  type PriceDisplayCurrency,
} from "@/lib/luchikey/modelPrice";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useGatewaySettings, useRelayGroups } from "../account/queries";
import {
  useGroupRates,
  useModelPlaza,
  useModelPricing,
} from "../account/pricingQueries";
import { requestCreateKey } from "../keys/createKeyIntent";
import { ByModelList } from "./ByModelList";
import { PriceFilters, type PriceViewMode } from "./PriceFilters";
import { PriceGroupCard } from "./PriceGroupCard";
import { subscribePriceViewRequest, takePriceViewPayload } from "./priceIntent";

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

  const canShowPublicPlaza =
    !signedIn &&
    Boolean(publicSettings?.modelPlazaEnabled) &&
    !publicSettings?.modelPlazaRequireAuth;

  const pricingQuery = useModelPricing(signedIn);
  const plazaQuery = useModelPlaza(canShowPublicPlaza);
  const groupsQuery = useRelayGroups();
  const groupRatesQuery = useGroupRates(signedIn);

  const activeQuery = signedIn ? pricingQuery : plazaQuery;
  const pricingData = activeQuery.data;

  const [mode, setMode] = useState<PriceViewMode>("byGroup");
  const [platform, setPlatform] = useState("all");
  const [search, setSearch] = useState("");
  const [currency, setCurrency] = useState<PriceDisplayCurrency>("USD");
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
    if (signedIn && !switchedAccount) return;
    setKeyScope(null);
  }, [signedIn, currentOwner]);

  useEffect(() => {
    const applyIntent = () => {
      const payload = takePriceViewPayload();
      if (!payload) return;
      if (payload.groupIds && payload.groupIds.length > 0) {
        setKeyScope({ groupIds: payload.groupIds, keyName: payload.keyName });
        setMode("byGroup");
      }
      if (payload.search !== undefined) {
        setSearch(payload.search);
      }
    };
    applyIntent();
    return subscribePriceViewRequest(applyIntent);
  }, []);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const handleCopyModel = async (name: string) => {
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
  };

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
      if (g.platform) set.add(g.platform);
      for (const m of g.models) {
        if (m.platform) set.add(m.platform);
      }
    }
    return Array.from(set).sort();
  }, [allGroups]);

  const scopedGroups = useMemo(() => {
    if (!keyScope) return allGroups;
    const wanted = new Set(keyScope.groupIds);
    return allGroups.filter((g) => wanted.has(g.id));
  }, [allGroups, keyScope]);

  const queryLower = search.trim().toLowerCase();
  const modelMatches = (group: PricingGroup, model: PricingModel) => {
    if (platform !== "all") {
      const effectivePlatform = model.platform || group.platform;
      if (effectivePlatform !== platform && group.platform !== platform) {
        return false;
      }
    }
    if (queryLower && !model.name.toLowerCase().includes(queryLower)) {
      return false;
    }
    return true;
  };

  const visibleGroupBlocks = useMemo(
    () =>
      scopedGroups
        .map((group) => ({
          group,
          models: group.models.filter((m) => modelMatches(group, m)),
        }))
        .filter((item) => item.models.length > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- modelMatches 仅依赖 platform 和 queryLower
    [scopedGroups, platform, queryLower],
  );

  const convertible = Boolean(pricingData && canConvertCurrency(pricingData));
  const activeCurrency: PriceDisplayCurrency = convertible ? currency : "USD";

  const keyScopeDisplay = useMemo(() => {
    if (!keyScope) return null;
    const names = keyScope.groupIds
      .map((id) => allGroups.find((g) => g.id === id)?.name ?? `#${id}`)
      .join(" / ");
    return { keyName: keyScope.keyName, groupsText: names };
  }, [keyScope, allGroups]);

  const resetFilters = () => {
    setPlatform("all");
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
          <PillButton
            size="sm"
            variant="outline"
            onClick={() => void activeQuery.refetch()}
          >
            {t("luchikey.pricing.refresh")}
          </PillButton>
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
            {publicSettings?.subscriptionEnabled && (
              <PillButton size="sm" onClick={() => onNavigate("lkWallet")}>
                {t("luchikey.pricing.openSubscriptions")}
              </PillButton>
            )}
            <PillButton
              size="sm"
              variant="outline"
              onClick={() => onNavigate("lkAccount")}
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
          groups={scopedGroups}
          filterFn={modelMatches}
          currency={activeCurrency}
          usdToCnyRate={pricingData?.usdToCnyRate ?? 0}
          currencyMeta={pricingData?.currency ?? null}
          groupRates={groupRatesQuery.data}
          bindableGroupIds={signedIn ? bindableGroupIds : undefined}
          serverTimezone={publicSettings?.serverTimezone}
          serverUtcOffset={publicSettings?.serverUtcOffset}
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
            currency={activeCurrency}
            usdToCnyRate={pricingData?.usdToCnyRate ?? 0}
            currencyMeta={pricingData?.currency ?? null}
            groupRates={groupRatesQuery.data}
            bindableGroupIds={signedIn ? bindableGroupIds : undefined}
            serverTimezone={publicSettings?.serverTimezone}
            serverUtcOffset={publicSettings?.serverUtcOffset}
            defaultExpanded={idx < 2 || Boolean(queryLower || keyScope)}
            forceExpanded={Boolean(queryLower || keyScope)}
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
              }
            }}
          >
            {t("luchikey.pricing.refresh")}
          </PillButton>
        }
      />

      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="flex flex-col gap-4 pb-8 pe-[22px] ps-[30px] pt-[18px]">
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

          {activeQuery.isError && pricingData && (
            <div className="rounded-2xl bg-[var(--lk-status-warn-bg)] px-4 py-2 text-[12.5px] text-[var(--lk-status-warn-fg)]">
              {t("luchikey.pricing.staleBanner")}
            </div>
          )}

          {(signedIn || canShowPublicPlaza) && pricingData && (
            <>
              <PriceFilters
                mode={mode}
                onModeChange={setMode}
                platforms={platforms}
                platform={platform}
                onPlatformChange={setPlatform}
                search={search}
                onSearchChange={setSearch}
                currency={activeCurrency}
                onCurrencyChange={setCurrency}
                canConvertCurrency={convertible}
                keyScope={keyScopeDisplay}
                onClearKeyScope={keyScope ? () => setKeyScope(null) : undefined}
              />

              {pricingData.usdToCnyRate > 0 ? (
                <p className="m-0 text-[11.5px] text-[var(--lk-ink-3)]">
                  {pricingData.usdToCnyRateDefaulted
                    ? t("luchikey.pricing.exchangeRateDefaultNote", {
                        rate: pricingData.usdToCnyRate,
                      })
                    : t("luchikey.pricing.exchangeRateNote", {
                        rate: pricingData.usdToCnyRate,
                      })}
                </p>
              ) : (
                <p className="m-0 text-[11.5px] text-[var(--lk-ink-3)]">
                  {t("luchikey.pricing.walletUnitFallback")}
                </p>
              )}
            </>
          )}

          {renderState()}
        </div>
      </div>
    </>
  );
}
