import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Search, X } from "lucide-react";
import {
  ChipGroup,
  FIELD_CLASS,
  isImeComposing,
  StatusPill,
} from "@/components/luchikey/kit";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { Input } from "@/components/ui/input";
import type { RelayGroup } from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import { groupTools } from "@/lib/luchikey/keyTools";
import {
  formatLocalizedGroupDescription,
  formatLocalizedGroupName,
  groupSearchHaystack,
} from "@/lib/luchikey/localizedGroupCopy";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { cn } from "@/lib/utils";
import { formatGroupRateLabel } from "./groupLabel";
import { GroupCapabilityTags } from "./GroupCapabilityTags";

/** 分组数量达到该阈值时展示搜索过滤框。 */
const SEARCH_THRESHOLD = 6;

interface GroupSelectorProps {
  groups: readonly RelayGroup[];
  value: string;
  onChange: (groupId: string) => void;
  groupRates?: RelayGroupRates;
  loading?: boolean;
  disabled?: boolean;
  listMaxHeightClass?: string;
}

export function groupEffectiveRate(
  group: Pick<RelayGroup, "id" | "rateMultiplier">,
  groupRates?: RelayGroupRates,
): number {
  const personal = groupRates?.[group.id];
  if (personal !== undefined && Number.isFinite(personal) && personal >= 0) {
    return personal;
  }
  return group.rateMultiplier;
}

/**
 * 新建 API Key 弹窗内嵌的结构化分组选择器：
 * 支持平台胶囊筛选、关键词搜索（名称/平台/适用工具/倍率/说明），并以双行卡片清晰呈现，
 * 彻底避免传统下拉列表长名称拥挤与弹出层溢出窗口的问题。
 */
export function GroupSelector({
  groups,
  value,
  onChange,
  groupRates,
  loading = false,
  disabled = false,
  listMaxHeightClass = "max-h-[min(240px,36vh)]",
}: GroupSelectorProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const searchId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [platformFilter, setPlatformFilter] = useState("all");
  const [search, setSearch] = useState("");

  const platforms = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const g of groups) {
      const p = g.platform.trim().toLowerCase();
      if (p && !seen.has(p)) {
        seen.add(p);
        list.push(p);
      }
    }
    return list;
  }, [groups]);

  const activePlatform =
    platformFilter === "all" || platforms.includes(platformFilter)
      ? platformFilter
      : "all";

  const query = search.trim().toLowerCase();

  const filtered = useMemo(() => {
    return groups.filter((group) => {
      if (
        activePlatform !== "all" &&
        group.platform.trim().toLowerCase() !== activePlatform
      ) {
        return false;
      }
      if (!query) return true;
      const tools = groupTools(group);
      const effectiveRate = groupEffectiveRate(group, groupRates);
      const haystack = [
        groupSearchHaystack(group),
        group.platform,
        formatPlatformName(group.platform, t),
        formatMultiplier(effectiveRate),
        formatGroupRateLabel(t, group, groupRates),
        effectiveRate === 0 ? t("luchikey.extraGroups.searchFreeKeywords") : "",
        ...tools.flatMap((app) => [app, APP_DISPLAY_NAME[app]]),
      ];
      return haystack.some((text) => text.toLowerCase().includes(query));
    });
  }, [groups, activePlatform, query, groupRates, t]);

  const selectedGroup = useMemo(
    () => groups.find((g) => String(g.id) === value) ?? null,
    [groups, value],
  );
  const selectedHidden =
    selectedGroup !== null && !filtered.some((g) => g.id === selectedGroup.id);
  const hasSelectedInFiltered = filtered.some((g) => String(g.id) === value);

  useEffect(() => {
    if (!value || !hasSelectedInFiltered) return;
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-testid="lk-group-option-${value}"]`,
    );
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [value, hasSelectedInFiltered]);

  const clearFilters = () => {
    if (disabled) return;
    setPlatformFilter("all");
    setSearch("");
  };

  return (
    <div className="flex flex-col gap-2">
      {(platforms.length > 1 || groups.length >= SEARCH_THRESHOLD) && (
        <div className="flex flex-col gap-2">
          {platforms.length > 1 && (
            <ChipGroup
              ariaLabel={t("luchikey.pricing.platformFilter")}
              value={activePlatform}
              onChange={setPlatformFilter}
              disabled={disabled}
              options={[
                {
                  value: "all",
                  label: t("luchikey.keys.groupAllPlatforms", {
                    n: groups.length,
                  }),
                },
                ...platforms.map((platform) => ({
                  value: platform,
                  label: formatPlatformName(platform, t),
                })),
              ]}
            />
          )}

          {groups.length >= SEARCH_THRESHOLD && (
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--lk-ink-3)]"
              />
              <Input
                id={searchId}
                disabled={disabled}
                aria-label={t("luchikey.keys.groupSearchPlaceholder")}
                placeholder={t("luchikey.keys.groupSearchPlaceholder")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (isImeComposing(event)) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                  } else if (event.key === "Escape" && search) {
                    event.preventDefault();
                    event.stopPropagation();
                    setSearch("");
                  }
                }}
                className={cn(FIELD_CLASS, "h-9 ps-8 pe-10 text-[13px]")}
              />
              {search && (
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={t("luchikey.keyTools.clearSearch")}
                  onClick={() => setSearch("")}
                  className="absolute end-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)]"
                >
                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {selectedHidden && selectedGroup && (
        <div className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--lk-line)] bg-[var(--lk-selected)] px-3 py-1.5 text-[12px] text-[var(--lk-ink-1)]">
          <span className="min-w-0 truncate font-medium">
            {t("luchikey.keys.groupFilteredOut", {
              name: formatLocalizedGroupName(selectedGroup, locale),
            })}
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={clearFilters}
            className="shrink-0 font-semibold text-[var(--lk-link)] underline-offset-2 hover:underline"
          >
            {t("luchikey.keys.groupClearFilter")}
          </button>
        </div>
      )}

      <div
        ref={listRef}
        role="radiogroup"
        aria-label={t("luchikey.keys.createGroup")}
        aria-disabled={disabled || undefined}
        onKeyDown={(event) => {
          if (disabled || filtered.length === 0) return;
          const currentIndex = filtered.findIndex(
            (g) => String(g.id) === value,
          );
          let nextIndex = -1;
          if (event.key === "ArrowDown" || event.key === "ArrowRight") {
            nextIndex =
              currentIndex >= 0 ? (currentIndex + 1) % filtered.length : 0;
          } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
            nextIndex =
              currentIndex >= 0
                ? (currentIndex - 1 + filtered.length) % filtered.length
                : filtered.length - 1;
          } else if (event.key === "Home") {
            nextIndex = 0;
          } else if (event.key === "End") {
            nextIndex = filtered.length - 1;
          }
          if (nextIndex < 0) return;
          event.preventDefault();
          const next = filtered[nextIndex];
          onChange(String(next.id));
          event.currentTarget
            .querySelector<HTMLButtonElement>(
              `[data-testid="lk-group-option-${next.id}"]`,
            )
            ?.focus();
        }}
        className={cn(
          "lk-shadow-hairline flex flex-col gap-1.5 overflow-y-auto rounded-[16px] bg-[var(--lk-page)] p-2",
          listMaxHeightClass,
        )}
      >
        {loading && groups.length === 0 ? (
          <div className="py-6 text-center text-[12.5px] text-[var(--lk-ink-3)]">
            {t("luchikey.keys.groupLoading")}
          </div>
        ) : groups.length === 0 ? (
          <div className="py-6 text-center text-[12.5px] text-[var(--lk-ink-3)]">
            {t("luchikey.keys.groupEmptyAll")}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-6 text-center text-[12.5px] text-[var(--lk-ink-3)]">
            <span>{t("luchikey.keys.groupEmptyMatch")}</span>
            {(activePlatform !== "all" || query !== "") && (
              <button
                type="button"
                disabled={disabled}
                onClick={clearFilters}
                className="text-[12px] font-semibold text-[var(--lk-link)] underline-offset-2 hover:underline"
              >
                {t("luchikey.keys.groupClearFilter")}
              </button>
            )}
          </div>
        ) : (
          filtered.map((group, idx) => {
            const isSelected = String(group.id) === value;
            const radioTabIndex =
              isSelected || (!hasSelectedInFiltered && idx === 0) ? 0 : -1;
            const tools = groupTools(group);
            const effectiveRate = groupEffectiveRate(group, groupRates);
            const personalDiff =
              groupRates?.[group.id] !== undefined &&
              Number.isFinite(groupRates[group.id]) &&
              groupRates[group.id] >= 0 &&
              groupRates[group.id] !== group.rateMultiplier;
            const rateTone =
              effectiveRate === 0 || personalDiff ? "ok" : "info";
            const rateLabel = formatGroupRateLabel(t, group, groupRates);

            const displayName = formatLocalizedGroupName(group, locale);
            const displayDescription = formatLocalizedGroupDescription(
              group,
              locale,
            );

            return (
              <button
                key={group.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={radioTabIndex}
                disabled={disabled}
                data-testid={`lk-group-option-${group.id}`}
                onClick={() => {
                  if (!disabled) onChange(String(group.id));
                }}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-[13px] border px-3 py-2 text-left motion-safe:transition-colors",
                  isSelected
                    ? "border-[var(--lk-link)] bg-[var(--lk-selected)]"
                    : "border-transparent bg-transparent hover:border-[var(--lk-line)] hover:bg-[var(--lk-fill)]",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border motion-safe:transition-colors",
                    isSelected
                      ? "border-[var(--lk-navy)] bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
                      : "border-[color:var(--lk-control-border)] bg-[var(--lk-page)]",
                  )}
                >
                  {isSelected && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                </span>

                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <span
                      title={displayName}
                      className="min-w-0 flex-1 break-words text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]"
                    >
                      {displayName}
                    </span>
                    <StatusPill
                      tone={rateTone}
                      dot={false}
                      size="sm"
                      className="shrink-0"
                    >
                      {rateLabel}
                    </StatusPill>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {group.platform.trim() && (
                      <span className="rounded-md bg-[var(--lk-fill)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--lk-ink-2)]">
                        {formatPlatformName(group.platform, t)}
                      </span>
                    )}
                    {tools.length > 0 ? (
                      tools.map((app) => (
                        <span
                          key={app}
                          className="rounded-md bg-[var(--lk-badge-green-bg)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--lk-badge-green-fg)]"
                        >
                          {APP_DISPLAY_NAME[app]}
                        </span>
                      ))
                    ) : (
                      <span className="rounded-md bg-[var(--lk-status-off-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--lk-status-off-fg)]">
                        {t("luchikey.keys.groupApiOnly")}
                      </span>
                    )}
                    <GroupCapabilityTags group={group} />
                  </div>

                  {displayDescription && (
                    <p
                      title={displayDescription}
                      className="mt-1 truncate text-[11.5px] leading-4 text-[var(--lk-ink-3)]"
                    >
                      {displayDescription}
                    </p>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
