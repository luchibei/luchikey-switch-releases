import { useTranslation } from "react-i18next";
import type { PelicanShowcaseGroup } from "@/lib/api/relayPelican";
import { cn } from "@/lib/utils";
import { groupName } from "./pelicanText";

/** 选中的分组；all = 全部分组 */
export type PelicanGroupFilterValue = "all" | number;

const CHIP_CLASS =
  "rounded-full border px-3 py-1 text-[12px] font-medium motion-safe:transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]";
const CHIP_ON =
  "border-[var(--lk-navy)] bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]";
const CHIP_OFF =
  "border-[var(--lk-line)] bg-[var(--lk-page)] text-[var(--lk-ink-2)] hover:border-[var(--lk-line-strong)]";

/**
 * 按分组筛选：一排能换行的胶囊（照价格页 PriceFilters），按钮用 aria-pressed。
 * 不用 SegmentedSwitch：它高度固定、不能换行，分组多了放不下。
 */
export function PelicanGroupFilter({
  groups,
  value,
  onChange,
}: {
  groups: readonly PelicanShowcaseGroup[];
  value: PelicanGroupFilterValue;
  onChange: (value: PelicanGroupFilterValue) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="group"
      aria-label={t("luchikey.pelican.filterLabel")}
      className="flex flex-wrap items-center gap-1.5"
    >
      <Chip selected={value === "all"} onSelect={() => onChange("all")}>
        {t("luchikey.pelican.allGroups")}
      </Chip>
      {groups.map((group) => (
        <Chip
          key={group.id}
          selected={value === group.id}
          onSelect={() => onChange(group.id)}
        >
          {t("luchikey.pelican.groupChip", {
            name: groupName(t, group),
            n: group.items.length,
          })}
        </Chip>
      ))}
    </div>
  );
}

function Chip({
  selected,
  onSelect,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(CHIP_CLASS, selected ? CHIP_ON : CHIP_OFF)}
    >
      {children}
    </button>
  );
}
