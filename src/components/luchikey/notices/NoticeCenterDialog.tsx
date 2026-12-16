import { useEffect, useRef, useState, type RefObject } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useAnnouncements } from "../account/supportQueries";
import { LotteryPendingSection } from "./LotteryPendingSection";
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
 * 看全文（打开就标为已读），左上角或 Esc 回到列表，再按 Esc 才关掉。列表顶上是「待抽奖」
 * （有抽奖次数时），点一行关掉公告、打开抽奖页。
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
  // 这次是点「待抽奖」一行关掉的：焦点交给抽奖页（定位到的奖池标题），不再放回铃铛
  const closedToNavigate = useRef(false);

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

  // 列表滚到哪儿只在这一次打开里记着（关掉时清零，不影响画面）；每次打开时焦点照常放回铃铛
  useEffect(() => {
    if (open) closedToNavigate.current = false;
    else listScroll.current = 0;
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

  const closeToNavigate = () => {
    closedToNavigate.current = true;
    close();
  };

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
          if (closedToNavigate.current) {
            // Radix 默认会把焦点放回打开前的元素（铃铛），会抢走抽奖页已经放好的焦点
            closedToNavigate.current = false;
            event.preventDefault();
            return;
          }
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
            top={<LotteryPendingSection onBeforeOpen={closeToNavigate} />}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
