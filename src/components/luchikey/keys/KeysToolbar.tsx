import { useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { LayoutList, ListChecks, Rows3, Search, X } from "lucide-react";
import {
  ChipGroup,
  FIELD_CLASS,
  isImeComposing,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { RelayGroup } from "@/lib/api/relayAccount";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import { cn } from "@/lib/utils";
import {
  KEY_SORT_ORDERS,
  KEY_STATUS_FILTERS,
  type KeySortOrder,
  type KeyStatusFilter,
} from "./keyListModel";

interface KeysToolbarProps {
  query: string;
  onQueryChange: (query: string) => void;
  status: KeyStatusFilter;
  onStatusChange: (status: KeyStatusFilter) => void;
  counts: Record<KeyStatusFilter, number>;
  sort: KeySortOrder;
  onSortChange: (sort: KeySortOrder) => void;
  groups?: readonly RelayGroup[];
  groupId?: number | null;
  onGroupIdChange?: (groupId: number | null) => void;
  /** 给不给「卡片 / 紧凑」切换（Key 多时才给） */
  showViewToggle: boolean;
  dense: boolean;
  onDenseChange: (dense: boolean) => void;
  /** 一共几把、筛选后显示几把 */
  total: number;
  shown: number;
  filtering: boolean;
  selecting?: boolean;
  onToggleSelect?: () => void;
  visibleRegularCount?: number;
  selectedVisibleCount?: number;
  onToggleSelectAll?: () => void;
}

/** Key 多时列表上面的一条：搜索、按状态筛选（带个数）、排序、列表样式，和「共 N 张」 */
export function KeysToolbar(props: KeysToolbarProps) {
  const { t } = useTranslation();
  return (
    <div data-testid="lk-keys-toolbar" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox query={props.query} onQueryChange={props.onQueryChange} />
        {props.groups && props.groups.length > 1 && props.onGroupIdChange && (
          <GroupFilterSelect
            groups={props.groups}
            groupId={props.groupId ?? null}
            onGroupIdChange={props.onGroupIdChange}
          />
        )}
        <SortSelect sort={props.sort} onSortChange={props.onSortChange} />
        {props.showViewToggle && (
          <SegmentedSwitch
            ariaLabel={t("luchikey.keyTools.view")}
            value={props.dense ? "dense" : "cards"}
            onChange={(value) => props.onDenseChange(value === "dense")}
            options={[
              {
                value: "cards",
                icon: LayoutList,
                label: t("luchikey.keyTools.viewCards"),
              },
              {
                value: "dense",
                icon: Rows3,
                label: t("luchikey.keyTools.viewDense"),
              },
            ]}
          />
        )}
        {props.onToggleSelect && (
          <PillButton
            type="button"
            variant={props.selecting ? "primary" : "soft"}
            size="sm"
            icon={ListChecks}
            aria-pressed={props.selecting}
            onClick={props.onToggleSelect}
          >
            {t("luchikey.keyTools.bulk.toggle")}
          </PillButton>
        )}
      </div>
      {props.selecting && props.onToggleSelectAll && (
        <div className="flex items-center gap-2 pt-0.5">
          <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-[var(--lk-ink-2)]">
            <Checkbox
              checked={
                (props.visibleRegularCount ?? 0) > 0 &&
                props.selectedVisibleCount === props.visibleRegularCount
                  ? true
                  : (props.selectedVisibleCount ?? 0) > 0
                    ? "indeterminate"
                    : false
              }
              onCheckedChange={() => props.onToggleSelectAll?.()}
            />
            {t("luchikey.keyTools.bulk.selectAll", {
              n: props.visibleRegularCount ?? 0,
            })}
          </label>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusChips
          status={props.status}
          counts={props.counts}
          onStatusChange={props.onStatusChange}
        />
        <p
          aria-live="polite"
          className="lk-num m-0 text-[12.5px] text-[var(--lk-ink-3)]"
        >
          {props.filtering
            ? t("luchikey.keyTools.filtered", {
                shown: props.shown,
                total: props.total,
              })
            : t("luchikey.keyTools.total", { total: props.total })}
        </p>
      </div>
    </div>
  );
}

function SearchBox({
  query,
  onQueryChange,
}: Pick<KeysToolbarProps, "query" | "onQueryChange">) {
  const { t } = useTranslation();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div role="search" className="relative min-w-[180px] flex-[1_1_220px]">
      <label htmlFor={id} className="sr-only">
        {t("luchikey.keyTools.search")}
      </label>
      <Search
        aria-hidden="true"
        className="lk-icon pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--lk-ink-3)]"
      />
      <input
        ref={inputRef}
        id={id}
        type="search"
        value={query}
        placeholder={t("luchikey.keyTools.searchPlaceholder")}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          // Esc 先清空搜索；空了再交给外层
          if (isImeComposing(event)) return;
          if (event.key === "Escape" && query) {
            event.stopPropagation();
            onQueryChange("");
          }
        }}
        className={cn(
          FIELD_CLASS,
          "w-full border ps-9 pe-9 outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)] [&::-webkit-search-cancel-button]:hidden",
        )}
      />
      {query && (
        <button
          type="button"
          aria-label={t("luchikey.keyTools.clearSearch")}
          onClick={() => {
            onQueryChange("");
            inputRef.current?.focus();
          }}
          className="absolute end-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)]"
        >
          <X aria-hidden="true" className="lk-icon h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

const ALL_GROUPS = "all";
const SELECT_CONTENT_CLASS = "rounded-2xl p-1 shadow-v7-lg";
const SELECT_ITEM_CLASS = "rounded-xl py-2";

function GroupFilterSelect({
  groups,
  groupId,
  onGroupIdChange,
}: {
  groups: readonly RelayGroup[];
  groupId: number | null;
  onGroupIdChange: (groupId: number | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  return (
    <div className="flex shrink-0 items-center gap-2">
      <label
        htmlFor={id}
        className="text-[13px] font-semibold text-[var(--lk-ink-2)]"
      >
        {t("luchikey.keyTools.groupFilter")}
      </label>
      <Select
        value={groupId === null ? ALL_GROUPS : String(groupId)}
        onValueChange={(raw) =>
          onGroupIdChange(raw === ALL_GROUPS ? null : Number(raw))
        }
      >
        <SelectTrigger
          id={id}
          aria-label={t("luchikey.keyTools.groupFilter")}
          className={cn(
            FIELD_CLASS,
            "w-auto min-w-[132px] max-w-[180px] gap-2",
          )}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className={SELECT_CONTENT_CLASS}>
          <SelectItem value={ALL_GROUPS} className={SELECT_ITEM_CLASS}>
            {t("luchikey.keyTools.allGroups")}
          </SelectItem>
          {groups.map((group) => (
            <SelectItem
              key={group.id}
              value={String(group.id)}
              className={SELECT_ITEM_CLASS}
            >
              {formatLocalizedGroupName(group, i18n.language)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function SortSelect({
  sort,
  onSortChange,
}: Pick<KeysToolbarProps, "sort" | "onSortChange">) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex shrink-0 items-center gap-2">
      <label
        htmlFor={id}
        className="text-[13px] font-semibold text-[var(--lk-ink-2)]"
      >
        {t("luchikey.keyTools.sort")}
      </label>
      <Select
        value={sort}
        onValueChange={(value) => {
          const next = KEY_SORT_ORDERS.find((order) => order === value);
          if (next) onSortChange(next);
        }}
      >
        <SelectTrigger
          id={id}
          aria-label={t("luchikey.keyTools.sort")}
          className={cn(FIELD_CLASS, "w-auto min-w-[120px] gap-2")}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className={SELECT_CONTENT_CLASS}>
          {KEY_SORT_ORDERS.map((order) => (
            <SelectItem key={order} value={order} className={SELECT_ITEM_CLASS}>
              {t(`luchikey.keyTools.sortOrder.${order}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function StatusChips({
  status,
  counts,
  onStatusChange,
}: Pick<KeysToolbarProps, "status" | "counts" | "onStatusChange">) {
  const { t } = useTranslation();
  return (
    <ChipGroup<KeyStatusFilter>
      ariaLabel={t("luchikey.keyTools.statusFilter")}
      size="md"
      value={status}
      onChange={onStatusChange}
      options={KEY_STATUS_FILTERS.map((item) => ({
        value: item,
        label: t(`luchikey.keyTools.status.${item}`),
        count: counts[item],
        // 没有这种状态的 Key 时灰掉（正选着的除外，免得点不回来）
        disabled: counts[item] === 0 && item !== status && item !== "all",
      }))}
    />
  );
}
