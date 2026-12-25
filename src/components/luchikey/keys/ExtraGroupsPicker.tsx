import {
  useCallback,
  useContext,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { QueryClientContext } from "@tanstack/react-query";
import { ArrowUpDown, TriangleAlert, X } from "lucide-react";
import {
  ChipGroup,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  isImeComposing,
} from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import type { RelayGroup } from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import type { GatewaySettings } from "@/lib/api/relayUsage";
import {
  formatLocalizedGroupName,
  groupSearchHaystack,
} from "@/lib/luchikey/localizedGroupCopy";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { cn } from "@/lib/utils";
import { relayQueryKeys } from "../account/queries";
import { groupLabel } from "./groupLabel";
import { groupEffectiveRate } from "./GroupSelector";

/** 一把 Key 最多几个分组（网关的上限，含主分组） */
export const MAX_KEY_GROUPS = 20;
/** 分组多于这个数时给一个筛选框 */
const SEARCH_FROM = 6;

interface ExtraGroupsPickerProps {
  /** 主分组（不在可选里） */
  primaryId: number | null;
  /** 选中的其他分组 */
  value: readonly number[];
  onChange: (next: number[]) => void;
  /** 能用的分组（网关 `/groups/available`） */
  groups: readonly RelayGroup[];
  groupRates?: RelayGroupRates;
  disabled?: boolean;
  /** 是否启用多分组选择（默认读 `publicSettings.apiKeyMultiGroupEnabled`，老网关缺省为 true） */
  multiGroupEnabled?: boolean;
}

/** 被动读取已缓存的公开设置中是否启用多分组（未加载或老网关默认 true） */
function useCachedMultiGroupEnabled(): boolean {
  const queryClient = useContext(QueryClientContext);
  const subscribe = useCallback(
    (listener: () => void) =>
      queryClient ? queryClient.getQueryCache().subscribe(listener) : () => {},
    [queryClient],
  );
  const getSnapshot = useCallback(
    () =>
      queryClient?.getQueryData<GatewaySettings>(relayQueryKeys.publicSettings)
        ?.apiKeyMultiGroupEnabled ?? true,
    [queryClient],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => true);
}

/** 选中的其他分组里，不在「能用的分组」里的（已停用或没权限了）：要去掉才能保存 */
export function unavailableGroupIds(
  value: readonly number[],
  groups: readonly RelayGroup[],
): number[] {
  const known = new Set(groups.map((group) => group.id));
  return value.filter((id) => !known.has(id));
}

/**
 * 「同时使用其他分组」（和网页控制台一样）：每次请求自动挑能用、倍率低的分组，按实际用的
 * 分组计费。选中的在上面一排、可以一个个去掉；下面是可选的分组（多了可以筛），连主分组最多 20 个。
 * 分组列表没取到（`groups` 为空）时只读：已有的分组照原样显示、不能去掉，免得把能用的分组
 * 当成「已停用」删掉。
 */
export function ExtraGroupsPicker({
  primaryId,
  value,
  onChange,
  groups,
  groupRates,
  disabled = false,
  multiGroupEnabled,
}: ExtraGroupsPickerProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const legendId = useId();
  const searchId = useId();
  const [search, setSearch] = useState("");
  const [platformFilter, setPlatformFilter] = useState("all");
  const [sortByRate, setSortByRate] = useState(false);
  const cachedMultiGroupEnabled = useCachedMultiGroupEnabled();
  const allowMultiGroup = multiGroupEnabled ?? cachedMultiGroupEnabled;
  const hidden = !allowMultiGroup && value.length === 0;
  // 列表没取到时什么都判断不了：只读，不把已有的分组说成停用
  const loaded = groups.length > 0;
  const byId = useMemo(
    () =>
      hidden
        ? new Map<number, RelayGroup>()
        : new Map(groups.map((group) => [group.id, group])),
    [groups, hidden],
  );
  const options = useMemo(
    () => (hidden ? [] : groups.filter((group) => group.id !== primaryId)),
    [groups, primaryId, hidden],
  );
  const { platforms, seenPlatforms } = useMemo(() => {
    const list: string[] = [];
    const seen = new Set<string>();
    if (!hidden) {
      for (const g of options) {
        const p = g.platform.trim().toLowerCase();
        if (p && !seen.has(p)) {
          seen.add(p);
          list.push(p);
        }
      }
    }
    return { platforms: list, seenPlatforms: seen };
  }, [options, hidden]);
  const activePlatform =
    platformFilter === "all" || seenPlatforms.has(platformFilter)
      ? platformFilter
      : "all";
  const query = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (hidden) return [];
    return options.filter((group) => {
      if (
        activePlatform !== "all" &&
        group.platform.trim().toLowerCase() !== activePlatform
      ) {
        return false;
      }
      if (!query) return true;
      return [
        groupSearchHaystack(group),
        group.platform,
        formatPlatformName(group.platform, t),
      ].some((text) => text.toLowerCase().includes(query));
    });
  }, [options, activePlatform, query, t, hidden]);
  const shown = useMemo(
    () =>
      !hidden && sortByRate
        ? [...filtered].sort(
            (a, b) =>
              groupEffectiveRate(a, groupRates) -
              groupEffectiveRate(b, groupRates),
          )
        : filtered,
    [filtered, sortByRate, groupRates, hidden],
  );
  const selected = useMemo(
    () => (hidden ? new Set<number>() : new Set(value)),
    [value, hidden],
  );
  if (hidden) {
    return null;
  }
  const full = value.length + 1 >= MAX_KEY_GROUPS;
  const toggle = (id: number, checked: boolean) => {
    if (disabled) return;
    onChange(checked ? [...value, id] : value.filter((item) => item !== id));
  };

  return (
    <fieldset
      disabled={disabled}
      aria-labelledby={legendId}
      className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
    >
      <span id={legendId} className={FIELD_LABEL_CLASS}>
        {t("luchikey.extraGroups.legend")}
      </span>
      <p className="m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.extraGroups.hint", { max: MAX_KEY_GROUPS })}
      </p>
      {value.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {value.map((id) => {
            const group = byId.get(id);
            const stale = loaded && !group;
            const name = group
              ? formatLocalizedGroupName(group, locale)
              : stale
                ? t("luchikey.extraGroups.unavailable", { id })
                : t("luchikey.extraGroups.unknown", { id });
            return (
              <span
                key={id}
                className={cn(
                  "inline-flex max-w-full items-center gap-1 rounded-full py-0.5 text-[12px] font-semibold",
                  loaded ? "pe-1 ps-2.5" : "px-2.5",
                  stale
                    ? "bg-[var(--lk-status-warn-bg)] text-[var(--lk-status-warn-fg)]"
                    : "bg-[var(--lk-selected)] text-[var(--lk-ink-1)]",
                )}
              >
                {stale && (
                  <TriangleAlert
                    aria-hidden="true"
                    className="lk-icon h-3.5 w-3.5"
                  />
                )}
                <span className="truncate">{name}</span>
                {loaded && (
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={t("luchikey.extraGroups.remove", { name })}
                    onClick={() => toggle(id, false)}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full hover:bg-[var(--lk-fill-hover)]"
                  >
                    <X aria-hidden="true" className="lk-icon h-3.5 w-3.5" />
                  </button>
                )}
              </span>
            );
          })}
          {loaded && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                if (!disabled) onChange([]);
              }}
              className="text-[12px] font-semibold text-[var(--lk-link)] underline-offset-2 hover:underline"
            >
              {t("luchikey.extraGroups.clear")}
            </button>
          )}
        </div>
      )}
      {allowMultiGroup && options.length >= 2 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {platforms.length > 1 ? (
            <ChipGroup
              ariaLabel={t("luchikey.pricing.platformFilter")}
              value={activePlatform}
              onChange={setPlatformFilter}
              disabled={disabled}
              options={[
                {
                  value: "all",
                  label: t("luchikey.keys.groupAllPlatforms", {
                    n: options.length,
                  }),
                },
                ...platforms.map((platform) => ({
                  value: platform,
                  label: formatPlatformName(platform, t),
                })),
              ]}
            />
          ) : (
            <span />
          )}
          <button
            type="button"
            aria-pressed={sortByRate}
            disabled={disabled}
            onClick={() => setSortByRate((v) => !v)}
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold motion-safe:transition-colors",
              sortByRate
                ? "border-[var(--lk-link)] bg-[var(--lk-selected)] text-[var(--lk-ink-1)]"
                : "border-[var(--lk-line)] bg-[var(--lk-fill)] text-[var(--lk-ink-2)] hover:text-[var(--lk-ink-1)]",
            )}
          >
            <ArrowUpDown aria-hidden="true" className="h-3 w-3" />
            <span>{t("luchikey.keyTools.extraGroupsSortRate")}</span>
          </button>
        </div>
      )}
      {allowMultiGroup && options.length >= SEARCH_FROM && (
        <Input
          id={searchId}
          aria-label={t("luchikey.extraGroups.search")}
          placeholder={t("luchikey.extraGroups.search")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          // 在新建 / 编辑 Key 的表单里：回车只是筛选，不提交表单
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
          className={cn(FIELD_CLASS, "h-9")}
        />
      )}
      {!allowMultiGroup ? null : !loaded ? (
        <p className="m-0 text-[12px] leading-4 text-[var(--lk-status-warn-fg)]">
          {t("luchikey.extraGroups.notLoaded")}
        </p>
      ) : options.length === 0 ? (
        <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
          {t("luchikey.extraGroups.none")}
        </p>
      ) : (
        <ul className="lk-shadow-hairline m-0 flex list-none flex-col gap-0.5 rounded-[14px] bg-[var(--lk-page)] p-1.5">
          {shown.length === 0 && (
            <li className="px-2 py-1.5 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.extraGroups.noMatch")}
            </li>
          )}
          {shown.map((group) => (
            <GroupOption
              key={group.id}
              label={groupLabel(t, group, locale, groupRates)}
              checked={selected.has(group.id)}
              disabled={disabled || (!selected.has(group.id) && full)}
              onChange={(checked) => toggle(group.id, checked)}
            />
          ))}
        </ul>
      )}
      {allowMultiGroup && full && (
        <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
          {t("luchikey.extraGroups.limitReached", { max: MAX_KEY_GROUPS })}
        </p>
      )}
    </fieldset>
  );
}

function GroupOption({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <li className="flex items-center gap-2 rounded-[10px] px-2 py-1.5 hover:bg-[var(--lk-fill)]">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(state) => onChange(state === true)}
      />
      <label
        htmlFor={id}
        className={cn(
          "min-w-0 flex-1 truncate text-[12.5px] text-[var(--lk-ink-1)]",
          disabled && "text-[var(--lk-ink-3)]",
        )}
        title={label}
      >
        {label}
      </label>
    </li>
  );
}
