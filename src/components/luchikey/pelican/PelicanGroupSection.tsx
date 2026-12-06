import { useId } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import type {
  PelicanShowcaseGroup,
  PelicanShowcaseItem,
} from "@/lib/api/relayPelican";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { PelicanCard } from "./PelicanCard";
import { groupMeta, groupName } from "./pelicanText";

/** 「全部分组」下每组最多显示几张（其余点「查看全部」） */
export const GROUP_PREVIEW_LIMIT = 8;

/** 白纸宽 680–780px 时排 3–4 列；窄窗口自动少几列 */
const GRID_CLASS =
  "m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3 p-0";

export interface PelicanGroupSectionProps {
  group: PelicanShowcaseGroup;
  /** 只看这一组：全部显示；否则最多 8 张，组尾放「查看全部」 */
  expanded: boolean;
  onShowGroup: (groupId: number) => void;
  onOpen: (item: PelicanShowcaseItem, group: string) => void;
  onGone: () => void;
}

/** 一个分组：平台、分组名、「N 个作品 · 最近更新」，下面是作品网格（最新在前） */
export function PelicanGroupSection({
  group,
  expanded,
  onShowGroup,
  onOpen,
  onGone,
}: PelicanGroupSectionProps) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const name = groupName(t, group);
  const shown = expanded
    ? group.items
    : group.items.slice(0, GROUP_PREVIEW_LIMIT);
  const hidden = group.items.length - shown.length;

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          {group.platform && name !== formatPlatformName(group.platform, t) && (
            <StatusPill tone="off" size="sm">
              {formatPlatformName(group.platform, t)}
            </StatusPill>
          )}
          <h2
            id={titleId}
            title={name}
            className="m-0 min-w-0 truncate text-[15px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]"
          >
            {name}
          </h2>
        </div>
        <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
          {groupMeta(t, group, i18n.language)}
        </p>
      </div>
      {group.items.length === 0 ? (
        <p className="m-0 rounded-[var(--lk-radius-inner)] border border-dashed border-[var(--lk-line-strong)] px-4 py-6 text-center text-[12.5px] text-[var(--lk-ink-3)]">
          {t("luchikey.pelican.groupEmpty")}
        </p>
      ) : (
        <ul className={GRID_CLASS}>
          {shown.map((item) => (
            <PelicanCard
              key={item.id}
              item={item}
              group={name}
              onOpen={(picked) => onOpen(picked, name)}
              onGone={onGone}
            />
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <div>
          <PillButton
            size="sm"
            variant="outline"
            trailingIcon={ChevronRight}
            onClick={() => onShowGroup(group.id)}
          >
            {t("luchikey.pelican.showAll", { n: group.items.length })}
          </PillButton>
        </div>
      )}
    </section>
  );
}
