import { useEffect, useRef, useState, type RefObject } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useAnnouncements } from "../account/supportQueries";
import { NoticeDetail } from "./NoticeDetail";
import { NoticeList } from "./NoticeList";
import { isUnread } from "./noticeModel";
import { useNoticeActions } from "./useNoticeActions";

export interface NoticeCenterDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * 关掉后焦点放回哪儿（标题条的铃铛）。不是用 DialogTrigger 打开的，Radix 不知道该放回哪儿，
   * 焦点会掉到页面最前面
   */
  returnFocusRef?: RefObject<HTMLElement>;
}

interface DetailView {
  id: number;
  /** 点开时列表里的顺序 */
  ids: readonly number[];
}

const NO_IDS: ReadonlySet<number> = new Set();

/**
 * 公告（原生，标题条的铃铛打开）：列表（未读在前、只看未读、全部已读），点一条在同一个对话框里
 * 看全文（打开就标为已读），左上角或 Esc 回到列表，再按 Esc 才关掉。
 */
export function NoticeCenterDialog({
  open,
  onOpenChange,
  returnFocusRef,
}: NoticeCenterDialogProps) {
  const announcements = useAnnouncements();
  const { markRead } = useNoticeActions();
  const [detail, setDetail] = useState<DetailView | null>(null);
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [readHere, setReadHere] = useState<ReadonlySet<number>>(NO_IDS);
  const [focusId, setFocusId] = useState<number | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  const listScroll = useRef(0);

  // 每次打开都从列表开始（「只看未读」保留）。在打开的这一次渲染里就改，不等画出来；
  // 关的时候不动，淡出动画里还是刚才的样子
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDetail(null);
      setFocusId(null);
      setReadHere(NO_IDS);
    }
  }

  // 列表滚到哪儿只在这一次打开里记着（关掉时清零，不影响画面）
  useEffect(() => {
    if (!open) listScroll.current = 0;
  }, [open]);

  const openNotice = (id: number, ids: readonly number[]) => {
    setDetail({ id, ids });
    const notice = announcements.data?.find((item) => item.id === id);
    if (notice && isUnread(notice)) {
      setReadHere((current) => new Set([...current, id]));
      void markRead(id);
    }
  };

  const backToList = () => {
    setFocusId(detail?.id ?? null);
    setDetail(null);
  };

  const close = () => onOpenChange(false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-[600px]"
        data-testid="lk-notice-center"
        onEscapeKeyDown={(event) => {
          if (!detail) return;
          event.preventDefault();
          backToList();
        }}
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef?.current;
          if (!target) return;
          event.preventDefault();
          target.focus();
        }}
      >
        {detail ? (
          <NoticeDetail
            id={detail.id}
            ids={detail.ids}
            onNavigate={(id) => openNotice(id, detail.ids)}
            onBack={backToList}
            onClose={close}
          />
        ) : (
          <NoticeList
            onlyUnread={onlyUnread}
            onOnlyUnreadChange={setOnlyUnread}
            keepIds={readHere}
            focusId={focusId}
            scrollTop={listScroll}
            onOpen={openNotice}
            onClose={close}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
