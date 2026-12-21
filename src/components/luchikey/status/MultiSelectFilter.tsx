import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Search } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { exceedsFilterLimit, type V2FilterOption } from "./v2Filters";

/** 选项多于这个数时顶部出现搜索框 */
const SEARCH_FROM = 9;
const POPOVER_CLASS =
  "w-[300px] max-w-[calc(100vw-32px)] rounded-2xl border-[var(--lk-line)] bg-[var(--lk-page)] p-1 text-[var(--lk-ink-1)] shadow-v7-lg";
const ROW_CLASS =
  "flex min-h-8 cursor-pointer items-center gap-2 rounded-xl px-2.5 py-1.5 text-[12.5px] hover:bg-[var(--lk-fill)] has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50";

export interface MultiSelectFilterProps {
  /** 维度名：「平台」「分组」「模型」 */
  label: string;
  options: readonly V2FilterOption[];
  selected: readonly string[];
  onChange: (values: string[]) => void;
  /** 目录还在读 */
  loading?: boolean;
  /** 目录读取失败等：整个触发器不能点，title 写原因 */
  disabledReason?: string;
}

function triggerValue(
  t: (key: string, options?: Record<string, unknown>) => string,
  options: readonly V2FilterOption[],
  selected: readonly string[],
): string {
  if (selected.length === 0) return t("luchikey.statusV2.filters.all");
  if (selected.length === 1) {
    return options.find((o) => o.value === selected[0])?.label ?? selected[0];
  }
  return t("luchikey.statusV2.filters.count", { count: selected.length });
}

/**
 * 多选筛选（照网页 FilterMultiSelect）：触发器「平台：全部 / 平台：Anthropic / 平台：3 项」；
 * 弹层首行「全部」清空，下面逐项勾选，勾选时不关；Esc 或点外面关闭，焦点回到触发器。
 */
export function MultiSelectFilter({
  label,
  options,
  selected,
  onChange,
  loading = false,
  disabledReason,
}: MultiSelectFilterProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const listId = useId();
  const keyword = search.trim().toLowerCase();
  const shown = useMemo(
    () =>
      keyword
        ? options.filter((o) => o.label.toLowerCase().includes(keyword))
        : options,
    [options, keyword],
  );
  const atLimit = options.some(
    (o) => !selected.includes(o.value) && exceedsFilterLimit(selected, o.value),
  );
  const toggle = (value: string) =>
    onChange(
      selected.includes(value)
        ? selected.filter((v) => v !== value)
        : [...selected, value],
    );

  const trigger = (
    <PillButton
      size="sm"
      variant="outline"
      trailingIcon={ChevronDown}
      disabled={Boolean(disabledReason)}
      title={disabledReason}
      aria-haspopup="dialog"
      className="max-w-[260px]"
    >
      <span className="truncate">
        {t("luchikey.statusV2.filters.trigger", {
          label,
          value: triggerValue(t, options, selected),
        })}
      </span>
    </PillButton>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch("");
      }}
    >
      {disabledReason ? (
        <span className="inline-flex" title={disabledReason}>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        </span>
      ) : (
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      )}
      <PopoverContent className={POPOVER_CLASS} aria-label={label}>
        {options.length >= SEARCH_FROM && (
          <label className="mb-1 flex h-8 items-center gap-2 rounded-xl bg-[var(--lk-fill)] px-2.5">
            <Search
              aria-hidden="true"
              className="h-3.5 w-3.5 text-[var(--lk-ink-3)]"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label={t("luchikey.statusV2.filters.search", { label })}
              aria-controls={listId}
              className="h-full min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-[var(--lk-ink-3)]"
              placeholder={t("luchikey.statusV2.filters.search", { label })}
            />
          </label>
        )}
        <div
          id={listId}
          role="group"
          aria-label={label}
          className="max-h-[280px] overflow-y-auto"
        >
          <label className={ROW_CLASS}>
            <Checkbox
              checked={selected.length === 0}
              onCheckedChange={() => onChange([])}
            />
            <span className="font-semibold">
              {t("luchikey.statusV2.filters.all")}
            </span>
          </label>
          <FilterOptionRows
            loading={loading}
            options={options}
            shown={shown}
            selected={selected}
            onToggle={toggle}
          />
        </div>
        {atLimit && (
          <p
            role="status"
            className="m-0 px-2.5 py-1.5 text-[11.5px] text-[var(--lk-status-warn-fg)]"
          >
            {t("luchikey.statusV2.filters.tooMany")}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

function FilterOptionRows({
  loading,
  options,
  shown,
  selected,
  onToggle,
}: {
  loading: boolean;
  options: readonly V2FilterOption[];
  shown: readonly V2FilterOption[];
  selected: readonly string[];
  onToggle: (value: string) => void;
}) {
  const { t } = useTranslation();
  if (loading && options.length === 0) {
    return (
      <div role="status" aria-label={t("luchikey.statusV2.filters.loading")}>
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="mx-2.5 my-2 h-4 rounded bg-[var(--lk-fill)] motion-safe:animate-pulse"
          />
        ))}
      </div>
    );
  }
  if (options.length === 0 || shown.length === 0) {
    return (
      <p className="m-0 px-2.5 py-2 text-[12px] text-[var(--lk-ink-3)]">
        {options.length === 0
          ? t("luchikey.statusV2.filters.noOptions")
          : t("luchikey.statusV2.filters.noMatch")}
      </p>
    );
  }
  return (
    <>
      {shown.map((option) => {
        const checked = selected.includes(option.value);
        const overLimit =
          !checked && exceedsFilterLimit(selected, option.value);
        const blocked =
          !checked && (option.disabledReason === "comma" || overLimit);
        const title =
          option.disabledReason === "comma"
            ? t("luchikey.statusV2.filters.commaModel")
            : overLimit
              ? t("luchikey.statusV2.filters.tooMany")
              : option.label;
        return (
          <label key={option.value} className={ROW_CLASS} title={title}>
            <Checkbox
              checked={checked}
              disabled={blocked}
              title={blocked ? title : undefined}
              onCheckedChange={() => onToggle(option.value)}
            />
            <span
              className={cn("min-w-0 truncate", checked && "font-semibold")}
            >
              {option.label}
            </span>
          </label>
        );
      })}
    </>
  );
}
