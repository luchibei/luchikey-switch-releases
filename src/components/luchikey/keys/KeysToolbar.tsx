import { useId } from "react";
import { useTranslation } from "react-i18next";
import { LayoutList, Rows3, Search, X } from "lucide-react";
import { FIELD_CLASS, SegmentedSwitch } from "@/components/luchikey/kit";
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
  /** 给不给「卡片 / 紧凑」切换（Key 多时才给） */
  showViewToggle: boolean;
  dense: boolean;
  onDenseChange: (dense: boolean) => void;
  /** 一共几把、筛选后显示几把 */
  total: number;
  shown: number;
  filtering: boolean;
}

/** Key 多时列表上面的一条：搜索、按状态筛选（带个数）、排序、列表样式，和「共 N 张」 */
export function KeysToolbar(props: KeysToolbarProps) {
  const { t } = useTranslation();
  return (
    <div data-testid="lk-keys-toolbar" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox query={props.query} onQueryChange={props.onQueryChange} />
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
      </div>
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
        id={id}
        type="search"
        value={query}
        placeholder={t("luchikey.keyTools.searchPlaceholder")}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          // Esc 先清空搜索；空了再交给外层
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
          onClick={() => onQueryChange("")}
          className="absolute end-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)]"
        >
          <X aria-hidden="true" className="lk-icon h-3.5 w-3.5" />
        </button>
      )}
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
      <select
        id={id}
        value={sort}
        onChange={(event) => {
          const next = KEY_SORT_ORDERS.find(
            (order) => order === event.target.value,
          );
          if (next) onSortChange(next);
        }}
        className={cn(
          FIELD_CLASS,
          "w-auto cursor-pointer border pe-8 outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]",
        )}
      >
        {KEY_SORT_ORDERS.map((order) => (
          <option key={order} value={order}>
            {t(`luchikey.keyTools.sortOrder.${order}`)}
          </option>
        ))}
      </select>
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
    <div
      role="group"
      aria-label={t("luchikey.keyTools.statusFilter")}
      className="flex flex-wrap items-center gap-1.5"
    >
      {KEY_STATUS_FILTERS.map((item) => {
        const selected = item === status;
        // 没有这种状态的 Key 时灰掉（正选着的除外，免得点不回来）
        const empty = counts[item] === 0 && !selected && item !== "all";
        return (
          <button
            key={item}
            type="button"
            aria-pressed={selected}
            disabled={empty}
            onClick={() => onStatusChange(item)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-semibold motion-safe:transition-colors disabled:cursor-not-allowed disabled:opacity-45",
              selected
                ? "bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
                : "bg-[var(--lk-fill)] text-[var(--lk-ink-2)] hover:bg-[var(--lk-fill-hover)]",
            )}
          >
            <span>{t(`luchikey.keyTools.status.${item}`)}</span>
            <span className="lk-num opacity-80">{counts[item]}</span>
          </button>
        );
      })}
    </div>
  );
}
