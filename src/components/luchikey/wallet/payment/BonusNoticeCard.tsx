import { useTranslation } from "react-i18next";
import { Gift } from "lucide-react";
import { RoundBadge } from "@/components/luchikey/kit";
import { NoticeMarkdown } from "../../notices/NoticeMarkdown";

/** 充值活动说明卡片：按 Markdown 安全渲染（链接用系统浏览器打开，不加载远程图片） */
export function BonusNoticeCard({ notice }: { notice: string }) {
  const { t } = useTranslation();
  return (
    <div
      role="note"
      aria-label={t("luchikey.pay.bonusNoticeLabel")}
      className="flex max-h-[160px] shrink-0 gap-3 overflow-y-auto rounded-[16px] bg-[var(--lk-status-warn-bg)] px-4 py-3"
    >
      <RoundBadge icon={Gift} tone="amber" size={28} />
      <NoticeMarkdown
        text={notice}
        className="min-w-0 flex-1 text-[13px] leading-5 text-[var(--lk-status-warn-fg)]"
      />
    </div>
  );
}
