import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, Search, X } from "lucide-react";
import { SegmentedSwitch } from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { PriceDisplayCurrency } from "@/lib/luchikey/modelPrice";
import { formatPlatformName } from "@/lib/luchikey/relay";

export type PriceViewMode = "byGroup" | "byModel";

interface PriceFiltersProps {
  mode: PriceViewMode;
  onModeChange: (mode: PriceViewMode) => void;
  platforms: readonly string[];
  platform: string;
  onPlatformChange: (platform: string) => void;
  search: string;
  onSearchChange: (value: string) => void;
  currency: PriceDisplayCurrency;
  onCurrencyChange: (value: PriceDisplayCurrency) => void;
  canConvertCurrency: boolean;
  keyScope?: {
    keyName?: string;
    groupsText: string;
  } | null;
  onClearKeyScope?: () => void;
}

export function PriceFilters({
  mode,
  onModeChange,
  platforms,
  platform,
  onPlatformChange,
  search,
  onSearchChange,
  currency,
  onCurrencyChange,
  canConvertCurrency,
  keyScope,
  onClearKeyScope,
}: PriceFiltersProps) {
  const { t } = useTranslation();
  const searchId = useId();

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <SegmentedSwitch
          ariaLabel={`${t("luchikey.pricing.modeByGroup")} / ${t("luchikey.pricing.modeByModel")}`}
          value={mode}
          onChange={(v) => onModeChange(v as PriceViewMode)}
          options={[
            { value: "byGroup", label: t("luchikey.pricing.modeByGroup") },
            { value: "byModel", label: t("luchikey.pricing.modeByModel") },
          ]}
        />
        {canConvertCurrency && (
          <SegmentedSwitch
            ariaLabel={`${t("luchikey.pricing.currencyUsd")} / ${t("luchikey.pricing.currencyCny")}`}
            value={currency}
            onChange={(v) => onCurrencyChange(v as PriceDisplayCurrency)}
            options={[
              { value: "USD", label: t("luchikey.pricing.currencyUsd") },
              { value: "CNY", label: t("luchikey.pricing.currencyCny") },
            ]}
          />
        )}
        <div className="relative min-w-[200px] flex-1">
          <label htmlFor={searchId} className="sr-only">
            {t("luchikey.pricing.searchPlaceholder")}
          </label>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--lk-ink-3)]"
          />
          <Input
            id={searchId}
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={t("luchikey.pricing.searchPlaceholder")}
            className="h-10 rounded-full border-[var(--lk-line)] bg-[var(--lk-fill)] pl-8 pr-8 text-[13px] text-[var(--lk-ink-1)] focus:bg-[var(--lk-page)]"
          />
          {search && (
            <button
              type="button"
              aria-label={t("luchikey.pricing.resetFilters")}
              onClick={() => onSearchChange("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-[var(--lk-ink-3)] hover:text-[var(--lk-ink-1)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-pressed={platform === "all"}
          onClick={() => onPlatformChange("all")}
          className={cn(
            "rounded-full border px-3 py-1 text-[12px] font-medium motion-safe:transition-colors",
            platform === "all"
              ? "border-[var(--lk-navy)] bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
              : "border-[var(--lk-line)] bg-[var(--lk-page)] text-[var(--lk-ink-2)] hover:border-[var(--lk-line-strong)]",
          )}
        >
          {t("luchikey.pricing.allPlatforms")}
        </button>
        {platforms.map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={platform === p}
            onClick={() => onPlatformChange(p)}
            className={cn(
              "rounded-full border px-3 py-1 text-[12px] font-medium motion-safe:transition-colors",
              platform === p
                ? "border-[var(--lk-navy)] bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
                : "border-[var(--lk-line)] bg-[var(--lk-page)] text-[var(--lk-ink-2)] hover:border-[var(--lk-line-strong)]",
            )}
          >
            {formatPlatformName(p, t)}
          </button>
        ))}
        {keyScope && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--lk-line-strong)] bg-[var(--lk-fill)] py-0.5 pe-1.5 ps-2.5 text-[12px] text-[var(--lk-ink-2)]">
            <span>
              {t("luchikey.pricing.keyScopeChip", {
                name: keyScope.keyName ?? "",
                groups: keyScope.groupsText,
              })}
            </span>
            {onClearKeyScope && (
              <button
                type="button"
                aria-label={t("luchikey.pricing.resetFilters")}
                onClick={onClearKeyScope}
                className="rounded-full p-0.5 text-[var(--lk-ink-3)] hover:text-[var(--lk-ink-1)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

export function CopyModelButton({
  copied,
  onCopy,
}: {
  copied: boolean;
  onCopy: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onCopy}
      title={t("luchikey.pricing.copyModelId")}
      aria-label={t("luchikey.pricing.copyModelId")}
      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--lk-ink-3)] motion-safe:transition-colors hover:bg-[var(--lk-fill)] hover:text-[var(--lk-ink-1)]"
    >
      {copied ? (
        <span className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full bg-[var(--lk-badge-green-bg)] text-[var(--lk-badge-green-fg)]">
          <Check className="h-3 w-3" />
        </span>
      ) : (
        <Copy className="h-3.5 w-3.5" />
      )}
    </button>
  );
}
