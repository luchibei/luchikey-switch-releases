import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronLeft, ChevronRight, Copy } from "lucide-react";
import {
  DialogActions,
  IconCircleButton,
  PillButton,
} from "@/components/luchikey/kit";
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { Announcement } from "@/lib/api/relayNotices";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import { useAnnouncements } from "../account/supportQueries";
import { NoticeMarkdown } from "./NoticeMarkdown";
import { noticeCopyText } from "./noticeMarkdownCopy";
import { formatNoticeDateTime, relativeNoticeTime } from "./noticeTime";

/** 改过一分钟以上才写「更新于」 */
const UPDATE_THRESHOLD_MS = 60_000;

export interface NoticeDetailProps {
  id: number;
  /** 打开时列表里的顺序（「上一条 / 下一条」按它走） */
  ids: readonly number[];
  onNavigate: (id: number) => void;
  onBack: () => void;
  onClose: () => void;
}

/** 一条公告的全文（在公告对话框里，左上角返回列表） */
export function NoticeDetail({
  id,
  ids,
  onNavigate,
  onBack,
  onClose,
}: NoticeDetailProps) {
  const { t } = useTranslation();
  const notice = useAnnouncements().data?.find((item) => item.id === id);
  const position = ids.indexOf(id);
  const previousId = position > 0 ? ids[position - 1] : undefined;
  const nextId =
    position >= 0 && position < ids.length - 1 ? ids[position + 1] : undefined;

  const copy = async () => {
    if (!notice) return;
    try {
      // 复制看到的文字：不带 Markdown 符号和标签，链接写成「文字 (地址)」
      await copyText(noticeCopyText(notice.title, notice.content));
      toast.success(t("luchikey.notices.copied"));
    } catch {
      toast.error(t("luchikey.notices.copyFailed"));
    }
  };

  return (
    <>
      <DialogHeader className="flex-row items-start gap-3 px-7 pb-2 pt-6">
        <IconCircleButton
          aria-label={t("luchikey.notices.back")}
          icon={ArrowLeft}
          variant="soft"
          // 列表那一行已经不在了：焦点放在返回上，键盘用户接着能操作
          autoFocus
          onClick={onBack}
        />
        <div className="min-w-0 flex-1">
          <DialogTitle className="break-words text-[18px] font-extrabold leading-6 tracking-[-0.01em] text-[var(--lk-ink-1)]">
            {notice
              ? notice.title || t("luchikey.notices.untitled")
              : t("luchikey.notices.gone")}
          </DialogTitle>
          <DialogDescription className="mt-1 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
            {notice ? (
              <NoticeMeta notice={notice} />
            ) : (
              t("luchikey.notices.goneHint")
            )}
          </DialogDescription>
        </div>
      </DialogHeader>
      {/* 换一条时从头看起 */}
      <div key={id} className="min-h-0 flex-auto overflow-y-auto px-7 py-3">
        {notice && <NoticeMarkdown text={notice.content} />}
      </div>
      <DialogActions>
        {ids.length > 1 && (
          <div className="me-auto flex gap-1.5">
            <PillButton
              variant="muted"
              icon={ChevronLeft}
              disabled={previousId === undefined}
              onClick={() => previousId !== undefined && onNavigate(previousId)}
            >
              {t("luchikey.notices.previous")}
            </PillButton>
            <PillButton
              variant="muted"
              trailingIcon={ChevronRight}
              disabled={nextId === undefined}
              onClick={() => nextId !== undefined && onNavigate(nextId)}
            >
              {t("luchikey.notices.next")}
            </PillButton>
          </div>
        )}
        {notice && (
          <PillButton variant="ghost" icon={Copy} onClick={() => void copy()}>
            {t("luchikey.notices.copy")}
          </PillButton>
        )}
        <PillButton variant="muted" onClick={onClose}>
          {t("common.close")}
        </PillButton>
      </DialogActions>
    </>
  );
}

/** 发布时间（一周以内带上几小时前）、改过的话写更新时间、有下线时间的写有效期 */
function NoticeMeta({ notice }: { notice: Announcement }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const created = Date.parse(notice.createdAt);
  const updated = notice.updatedAt ? Date.parse(notice.updatedAt) : Number.NaN;
  const time = formatNoticeDateTime(notice.createdAt, locale);
  const ago = relativeNoticeTime(notice.createdAt, locale, t);
  const parts = [
    ago
      ? t("luchikey.notices.publishedAt", { time, ago })
      : t("luchikey.notices.publishedOn", { time }),
    notice.updatedAt && updated - created > UPDATE_THRESHOLD_MS
      ? t("luchikey.notices.updatedAt", {
          time: formatNoticeDateTime(notice.updatedAt, locale),
        })
      : null,
    notice.endsAt
      ? t("luchikey.notices.endsAt", {
          time: formatNoticeDateTime(notice.endsAt, locale),
        })
      : null,
  ];
  return <>{parts.filter(Boolean).join(" · ")}</>;
}
