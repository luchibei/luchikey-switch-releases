import { useTranslation } from "react-i18next";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { RoundBadge } from "@/components/luchikey/kit";
import type { HubItem } from "./useHubItems";

/**
 * 全部功能页上的一格（和钱包页「订单与其他」同一个样子）：圆形图标、名字、最多两行说明，
 * 右边是角标和去向（应用里打开 ›，控制台窗口或浏览器 ↗）。
 */
export function HubTile({
  item,
  onOpen,
}: {
  item: HubItem;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const native = item.feature.kind === "native";
  const Trailing = native ? ChevronRight : ArrowUpRight;
  return (
    <button
      type="button"
      data-hub-feature={item.feature.id}
      onClick={() => onOpen()}
      title={`${item.label}：${item.hint}`}
      className="lk-row group flex h-full min-h-[60px] w-full items-center gap-3 py-2.5 pe-4 ps-2.5 text-start hover:bg-[var(--lk-fill-hover)] motion-safe:transition-colors"
    >
      <RoundBadge tone={item.feature.tone} size={40} icon={item.feature.icon} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[14px] font-bold leading-[18px] text-[var(--lk-ink-1)]">
            {item.label}
          </span>
          {item.badge && (
            // 数字只给眼睛看；读屏念整句
            <span className="lk-num shrink-0 rounded-full bg-[var(--lk-danger-bg)] px-1.5 text-[11px] font-bold leading-[18px] text-[var(--lk-danger-fg)]">
              <span aria-hidden="true">{item.badge.text}</span>
              <span className="sr-only">{item.badge.label}</span>
            </span>
          )}
        </span>
        <span className="mt-0.5 line-clamp-2 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {item.hint}
        </span>
      </span>
      <Trailing
        aria-hidden="true"
        className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-3)] group-hover:text-[var(--lk-ink-1)]"
      />
      {!native && (
        <span className="sr-only">{t("luchikey.hub.opensOutside")}</span>
      )}
    </button>
  );
}
