import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, Search, Sparkles, X } from "lucide-react";
import {
  ChipGroup,
  FIELD_CLASS,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { cn } from "@/lib/utils";
import type { GroupOption, RateOption } from "./priceSearch";

const SELECT_CONTENT_CLASS = "rounded-2xl p-1 shadow-v7-lg";
const SELECT_ITEM_CLASS = "rounded-xl py-2";

export type PriceViewMode = "byGroup" | "byModel";

interface PriceFiltersProps {
  mode: PriceViewMode;
  onModeChange: (mode: PriceViewMode) => void;
  platforms: readonly string[];
  platform: string;
  onPlatformChange: (platform: string) => void;
  groupOptions: readonly GroupOption[];
  groupId: number | "all";
  onGroupIdChange: (groupId: number | "all") => void;
  rateOptions: readonly RateOption[];
  rate: string;
  onRateChange: (rate: string) => void;
  hasImageModels: boolean;
  imageOnly: boolean;
  onImageOnlyChange: (next: boolean) => void;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  search: string;
  onSearchChange: (value: string) => void;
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
  groupOptions,
  groupId,
  onGroupIdChange,
  rateOptions,
  rate,
  onRateChange,
  hasImageModels,
  imageOnly,
  onImageOnlyChange,
  hasActiveFilters,
  onResetFilters,
  search,
  onSearchChange,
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
            className="h-10 rounded-full border-[var(--lk-line)] bg-[var(--lk-fill)] pl-8 pr-10 text-[13px] text-[var(--lk-ink-1)] focus:bg-[var(--lk-page)]"
          />
          {search && (
            <button
              type="button"
              aria-label={t("luchikey.keyTools.clearSearch")}
              onClick={() => onSearchChange("")}
              className="absolute end-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <ChipGroup
          ariaLabel={t("luchikey.pricing.platformFilter")}
          value={platform}
          onChange={onPlatformChange}
          options={[
            { value: "all", label: t("luchikey.pricing.allPlatforms") },
            ...platforms.map((p) => ({
              value: p,
              label: formatPlatformName(p, t),
            })),
          ]}
        />
        {keyScope && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--lk-line-strong)] bg-[var(--lk-fill)] py-px pe-1.5 ps-2.5 text-[12px] text-[var(--lk-ink-2)]">
            <span>
              {t("luchikey.pricing.keyScopeChip", {
                name: keyScope.keyName ?? "",
                groups: keyScope.groupsText,
              })}
            </span>
            {onClearKeyScope && (
              <button
                type="button"
                aria-label={t("luchikey.pricing.clearKeyScope")}
                onClick={onClearKeyScope}
                className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={groupId === "all" ? "all" : String(groupId)}
          onValueChange={(v) =>
            onGroupIdChange(v === "all" ? "all" : Number(v))
          }
        >
          <SelectTrigger
            aria-label={t("luchikey.pricing.groupFilterLabel")}
            className={cn(
              FIELD_CLASS,
              "h-9 w-[220px] rounded-full text-[12.5px]",
            )}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}>
            <SelectItem value="all" className={SELECT_ITEM_CLASS}>
              {t("luchikey.pricing.allGroups")}
            </SelectItem>
            {groupOptions.map((opt) => (
              <SelectItem
                key={opt.id}
                value={String(opt.id)}
                disabled={opt.disabled}
                className={SELECT_ITEM_CLASS}
              >
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {rateOptions.length >= 2 && (
          <Select value={rate} onValueChange={onRateChange}>
            <SelectTrigger
              aria-label={t("luchikey.pricing.rateFilterLabel")}
              className={cn(
                FIELD_CLASS,
                "h-9 w-[132px] rounded-full text-[12.5px]",
              )}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              <SelectItem value="all" className={SELECT_ITEM_CLASS}>
                {t("luchikey.pricing.allRates")}
              </SelectItem>
              {rateOptions.map((opt) => (
                <SelectItem
                  key={opt.value}
                  value={opt.value}
                  disabled={opt.disabled}
                  className={SELECT_ITEM_CLASS}
                >
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {hasImageModels && (
          <button
            type="button"
            aria-pressed={imageOnly}
            onClick={() => onImageOnlyChange(!imageOnly)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium motion-safe:transition-colors",
              imageOnly
                ? "bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
                : "border border-[color:var(--lk-line)] bg-[var(--lk-page)] text-[var(--lk-ink-2)] hover:bg-[var(--lk-fill)]",
            )}
          >
            <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
            {t("luchikey.pricing.imageOnly")}
          </button>
        )}

        {hasActiveFilters && (
          <PillButton variant="link" size="sm" onClick={onResetFilters}>
            {t("luchikey.pricing.resetFilters")}
          </PillButton>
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
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--lk-ink-3)] motion-safe:transition-colors hover:bg-[var(--lk-fill)] hover:text-[var(--lk-ink-1)]"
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
