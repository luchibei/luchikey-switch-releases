import { useTranslation } from "react-i18next";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import type { PelicanShowcaseItem } from "@/lib/api/relayPelican";
import { formatDateTime } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { PelicanStage } from "./PelicanStage";
import { isPelicanItemGone, usePelicanItem } from "./pelicanQueries";
import { itemFacts } from "./pelicanText";
import { useNearViewport } from "./useNearViewport";

export interface PelicanCardProps {
  item: PelicanShowcaseItem;
  group: string;
  onOpen: (item: PelicanShowcaseItem) => void;
  onGone: () => void;
}

/**
 * 一张作品卡：上面是 4:3 的静态预览（到了视口附近才拉正文，离开视口附近就卸掉框），下面是模型、推理强度和耗时、
 * 生成时间。整张卡可点（盖在上面的按钮；按钮里不能放 iframe），打开预览对话框。
 */
export function PelicanCard({ item, group, onOpen, onGone }: PelicanCardProps) {
  const { t, i18n } = useTranslation();
  const [previewRef, near] = useNearViewport<HTMLDivElement>();
  const query = usePelicanItem(item.id, near.reached);
  const reduceMotion = usePrefersReducedMotion();
  const time = formatDateTime(item.generatedAt, i18n.language);
  const facts = itemFacts(t, item);
  const errorTitle =
    query.isError && !query.data
      ? isPelicanItemGone(query.error)
        ? t("luchikey.pelican.stage.gone")
        : relayErrorMessage(t, query.error)
      : undefined;

  return (
    <li
      data-testid="lk-pelican-card"
      className="lk-row relative flex min-w-0 flex-col overflow-hidden hover:bg-[var(--lk-fill-hover)] motion-safe:transition-colors"
    >
      <div
        ref={previewRef}
        className="relative aspect-[4/3] w-full overflow-hidden rounded-t-[inherit] bg-[var(--lk-fill)]"
      >
        <PelicanStage
          query={query}
          // 滚远了只留占位：iframe 卸掉，动画（含停不住的 SMIL）不再跑；处理结果还在缓存里
          load={near.reached && near.visible}
          variant="thumb"
          title={t("luchikey.pelican.stage.frameTitle", {
            group,
            model: item.model,
          })}
          mode="fit"
          paused={reduceMotion}
          onGone={onGone}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-0.5 px-3 pb-2.5 pt-2">
        <span className="line-clamp-2 text-[12.5px] font-bold leading-[17px] text-[var(--lk-ink-1)] [overflow-wrap:anywhere]">
          {item.model}
        </span>
        {facts && (
          <span className="truncate text-[11.5px] leading-4 text-[var(--lk-ink-2)]">
            {facts}
          </span>
        )}
        <span className="lk-num text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
          {time}
        </span>
      </div>
      <button
        type="button"
        title={errorTitle ?? item.model}
        aria-label={t("luchikey.pelican.cardLabel", {
          group,
          model: item.model,
          time,
        })}
        onClick={() => onOpen(item)}
        className="absolute inset-0 rounded-[inherit] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
      />
    </li>
  );
}
