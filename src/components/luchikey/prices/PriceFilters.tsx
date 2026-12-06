import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, Search, X } from "lucide-react";
import { ChipGroup, SegmentedSwitch } from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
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
