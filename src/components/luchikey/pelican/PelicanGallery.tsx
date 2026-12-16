import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  PelicanShowcase,
  PelicanShowcaseItem,
} from "@/lib/api/relayPelican";
import {
  PelicanGroupFilter,
  type PelicanGroupFilterValue,
} from "./PelicanGroupFilter";
import { PelicanGroupSection } from "./PelicanGroupSection";
import {
  PelicanPreviewDialog,
  type PelicanPreviewTarget,
} from "./PelicanPreviewDialog";
import { showcaseRules } from "./pelicanText";

export interface PelicanGalleryProps {
  data: PelicanShowcase;
  /** 选中的分组（页面记着：列表重新加载时不丢） */
  selected: PelicanGroupFilterValue;
  onSelect: (value: PelicanGroupFilterValue) => void;
  /** 「查看全部 N 个」：切到该分组 */
  onShowGroup: (groupId: number) => void;
  /** 作品过期或被移除：刷新一次列表 */
  onGone: () => void;
}

/** 选中的分组不在列表里了（刷新后被撤下）：退回全部分组 */
export function effectiveGroup(
  data: PelicanShowcase,
  selected: PelicanGroupFilterValue,
): PelicanGroupFilterValue {
  return selected !== "all" && data.groups.some((g) => g.id === selected)
    ? selected
    : "all";
}

/**
 * 有分组时的作品页：说明、规则行、分组筛选（多于一组时）、每组一节、预览对话框。
 * 顺序照接口：分组按站点顺序，作品最新在前；接口不分页（读取时已按每组上限截断）。
 */
export function PelicanGallery({
  data,
  selected,
  onSelect,
  onShowGroup,
  onGone,
}: PelicanGalleryProps) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<PelicanPreviewTarget | null>(null);
  const current = effectiveGroup(data, selected);
  const shown =
    current === "all"
      ? data.groups
      : data.groups.filter((group) => group.id === current);
  const hasItems = data.groups.some((group) => group.items.length > 0);
  const open = (item: PelicanShowcaseItem, group: string) =>
    setPreview({ item, group });

  return (
    <>
      <div className="flex flex-col gap-2">
        {hasItems && (
          <p className="m-0 rounded-[var(--lk-radius-inner)] bg-[var(--lk-fill)] px-3.5 py-2.5 text-[12.5px] leading-[19px] text-[var(--lk-ink-2)]">
            {t("luchikey.pelican.notice")}
          </p>
        )}
        <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
          {showcaseRules(t, data)}
        </p>
      </div>
      {data.groups.length > 1 && (
        <PelicanGroupFilter
          groups={data.groups}
          value={current}
          onChange={onSelect}
        />
      )}
      {shown.map((group) => (
        <PelicanGroupSection
          key={group.id}
          group={group}
          expanded={current !== "all"}
          onShowGroup={onShowGroup}
          onOpen={open}
          onGone={onGone}
        />
      ))}
      <PelicanPreviewDialog
        target={preview}
        onClose={() => setPreview(null)}
        onGone={onGone}
      />
    </>
  );
}
