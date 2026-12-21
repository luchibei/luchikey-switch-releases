import { useId } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import { HelpTip } from "@/components/ui/help-tip";
import { cn } from "@/lib/utils";
import { V3ComponentRow } from "./V3ComponentRow";
import type { GroupImpact } from "./statusImpact";
import type { V3CellContext } from "./v3Cells";
import { formatV3Availability, type V3Category } from "./v3Format";

/**
 * V3 分类列表：分类名（有说明时带「?」）、可折叠的「N 个组件」、分类可用率，以及各组件行。
 * 过滤和折叠状态由 V3Section 管，这里只画。
 */
export function V3StatusView({
  categories,
  cellContext,
  collapsed,
  highlightedId,
  impactByGroupId,
  onToggle,
  onReportIssue,
}: {
  categories: readonly V3Category[];
  cellContext: V3CellContext;
  collapsed: ReadonlySet<number>;
  highlightedId?: number | null;
  impactByGroupId?: ReadonlyMap<number, GroupImpact>;
  onToggle: (categoryId: number) => void;
  onReportIssue?: (name: string) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      {categories.map((cat) => (
        <V3CategoryBlock
          key={cat.id}
          category={cat}
          cellContext={cellContext}
          expanded={!collapsed.has(cat.id)}
          highlightedId={highlightedId}
          impactByGroupId={impactByGroupId}
          onToggle={() => onToggle(cat.id)}
          onReportIssue={onReportIssue}
        />
      ))}
    </div>
  );
}

function V3CategoryBlock({
  category,
  cellContext,
  expanded,
  highlightedId,
  impactByGroupId,
  onToggle,
  onReportIssue,
}: {
  category: V3Category;
  cellContext: V3CellContext;
  expanded: boolean;
  highlightedId?: number | null;
  impactByGroupId?: ReadonlyMap<number, GroupImpact>;
  onToggle: () => void;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const listId = useId();
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <h2
            title={category.name}
            className="m-0 truncate text-[13.5px] font-bold text-[var(--lk-ink-2)]"
          >
            {category.name}
          </h2>
          {category.description && (
            <HelpTip title={category.name} side="bottom">
              <span className="whitespace-pre-line">
                {category.description}
              </span>
            </HelpTip>
          )}
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={onToggle}
            className="lk-num inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[12px] text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill)] hover:text-[var(--lk-ink-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
          >
            {t("luchikey.status.v3.componentCount", {
              count: category.components.length,
            })}
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "h-3.5 w-3.5 motion-safe:transition-transform",
                expanded && "rotate-180",
              )}
            />
          </button>
        </div>
        <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
          {t("luchikey.status.v3.availabilityValue", {
            value: formatV3Availability(category.availability),
          })}
        </span>
      </div>
      <div id={listId} hidden={!expanded} className="flex flex-col gap-2.5">
        {expanded &&
          category.components.map((comp) => (
            <V3ComponentRow
              key={comp.id}
              comp={comp}
              cellContext={cellContext}
              highlighted={highlightedId === comp.id}
              impact={
                comp.groupId !== null
                  ? impactByGroupId?.get(comp.groupId)
                  : undefined
              }
              onReportIssue={onReportIssue}
            />
          ))}
      </div>
    </div>
  );
}
