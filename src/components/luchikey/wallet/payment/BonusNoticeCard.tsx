import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Gift } from "lucide-react";
import { RoundBadge } from "@/components/luchikey/kit";
import { cn } from "@/lib/utils";
import { NoticeMarkdown } from "../../notices/NoticeMarkdown";

/** 多行或较长文本按需给出「展开全文 / 收起」（避免充值弹窗内双竖滚） */
function looksLongNotice(text: string): boolean {
  const lines = text.split(/\r?\n/);
  return lines.length > 3 || text.length > 140;
}

/** 充值活动说明卡片：按 Markdown 安全渲染（链接用系统浏览器打开，不加载远程图片） */
export function BonusNoticeCard({ notice }: { notice: string }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(() => looksLongNotice(notice));
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setExpanded(false);
    setClamped(looksLongNotice(notice));
  }, [notice]);

  useEffect(() => {
    if (expanded) return;
    const el = contentRef.current;
    if (!el) return;
    const measure = () => {
      const md = el.firstElementChild as HTMLElement | null;
      if (!md) return;
      if (md.clientHeight === 0 && md.scrollHeight === 0) return;
      setClamped(md.scrollHeight > md.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [notice, expanded]);

  return (
    <div
      role="note"
      aria-label={t("luchikey.pay.bonusNoticeLabel")}
      className="flex shrink-0 gap-3 rounded-[16px] bg-[var(--lk-status-warn-bg)] px-4 py-3"
    >
      <RoundBadge icon={Gift} tone="amber" size={28} />
      <div ref={contentRef} className="min-w-0 flex-1">
        <NoticeMarkdown
          text={notice}
          className={cn(
            "min-w-0 text-[13px] leading-5 text-[var(--lk-status-warn-fg)]",
            !expanded && "line-clamp-3",
          )}
        />
        {(clamped || expanded) && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="mt-1.5 inline-flex items-center gap-0.5 rounded-[6px] text-[12px] font-semibold text-[var(--lk-status-warn-fg)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
          >
            <span>
              {expanded
                ? t("luchikey.pay.bonusNoticeCollapse", {
                    defaultValue: "收起",
                  })
                : t("luchikey.pay.bonusNoticeExpand", {
                    defaultValue: "展开全文",
                  })}
            </span>
            {expanded ? (
              <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
            )}
          </button>
        )}
      </div>
    </div>
  );
}
