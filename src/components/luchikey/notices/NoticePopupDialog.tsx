import { type MutableRefObject, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, Megaphone } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  PillButton,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { Announcement } from "@/lib/api/relayNotices";
import { NoticeMarkdown } from "./NoticeMarkdown";
import { noticeCopyText } from "./noticeMarkdownCopy";
import { noticeTimeLabel } from "./noticeTime";

export interface NoticePopupDialogProps {
  open: boolean;
  notice: Announcement;
  others: number;
  laterRef: RefObject<HTMLButtonElement>;
  returnFocus: MutableRefObject<HTMLElement | null>;
  onLater: () => void;
  onAcknowledge: () => void;
}

export function NoticePopupDialog({
  open,
  notice,
  others,
  laterRef,
  returnFocus,
  onLater,
  onAcknowledge,
}: NoticePopupDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onLater();
      }}
    >
      <DialogContent
        className="max-w-[520px]"
        data-testid="lk-notice-popup"
        // 焦点放在「稍后再看」上：它只是关掉。不放在「我知道了」上（手上正按着的空格、回车会把
        // 还没看的公告标成已读），也不落在正文的链接上（一按回车就打开网页）
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          laterRef.current?.focus();
        }}
        // 关掉后焦点回到弹出前的地方（还在页面上的话）；没有触发按钮，Radix 默认放不回去
        onCloseAutoFocus={(event) => {
          const target = returnFocus.current;
          returnFocus.current = null;
          if (!target || !document.contains(target)) return;
          event.preventDefault();
          target.focus();
        }}
      >
        <PopupBody
          notice={notice}
          others={others}
          laterRef={laterRef}
          onLater={onLater}
          onAcknowledge={onAcknowledge}
        />
      </DialogContent>
    </Dialog>
  );
}

function PopupBody({
  notice,
  others,
  laterRef,
  onLater,
  onAcknowledge,
}: {
  notice: Announcement;
  others: number;
  laterRef: RefObject<HTMLButtonElement>;
  onLater: () => void;
  onAcknowledge: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  const time = noticeTimeLabel(notice.createdAt, i18n.language, t);
  const description =
    others > 0
      ? `${time} · ${t("luchikey.notices.popupMore", { n: others })}`
      : time;
  return (
    <>
      <DialogHeading
        icon={Megaphone}
        tone="amber"
        title={notice.title || t("luchikey.notices.untitled")}
        description={description}
      />
      {/* 窗口矮时只滚正文：标题和按钮一直看得见 */}
      <div className="min-h-0 flex-auto overflow-y-auto px-7 py-2">
        <NoticeMarkdown text={notice.content} />
      </div>
      <DialogActions>
        <PillButton
          variant="ghost"
          icon={copied ? Check : Copy}
          className="me-auto"
          onClick={() =>
            void copy(noticeCopyText(notice.title, notice.content), {
              successMessage: t("luchikey.notices.copied"),
              errorMessage: t("luchikey.notices.copyFailed"),
            })
          }
        >
          {t("luchikey.notices.copy")}
        </PillButton>
        <PillButton
          ref={laterRef}
          variant="muted"
          title={t("luchikey.notices.popupLaterHint")}
          onClick={onLater}
        >
          {t("luchikey.notices.popupLater")}
        </PillButton>
        <PillButton
          icon={Check}
          title={t("luchikey.notices.popupAckHint")}
          onClick={onAcknowledge}
        >
          {t("luchikey.notices.popupAck")}
        </PillButton>
      </DialogActions>
    </>
  );
}
