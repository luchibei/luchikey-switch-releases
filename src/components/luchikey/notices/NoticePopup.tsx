import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, Megaphone } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  PillButton,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { focusManager } from "@tanstack/react-query";
import { popupQueue, type Announcement } from "@/lib/api/relayNotices";
import { isTextEditableTarget } from "@/utils/domUtils";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useProfile } from "../account/accountQueries";
import { useAnnouncements } from "../account/supportQueries";
import { NoticeMarkdown } from "./NoticeMarkdown";
import { noticeCopyText } from "./noticeMarkdownCopy";
import {
  isPopupsDeferredThisSession,
  popupMemory,
  rememberPopup,
  shownPopupIds,
  subscribePopupMemory,
} from "./noticeSession";
import { noticeTimeLabel } from "./noticeTime";
import {
  FIRST_POPUP_DELAY_MS,
  NEXT_POPUP_DELAY_MS,
  POPUP_IDLE_MS,
  POPUP_RECHECK_MS,
} from "./popupTiming";
import { useNoticeActions } from "./useNoticeActions";

let lastInteractionAt = 0;

/** 开着别的对话框或菜单（充值、公告列表、下拉菜单、选择器……）时先不弹，等它关了 */
function anotherDialogOpen(): boolean {
  return (
    document.querySelector(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]',
    ) !== null
  );
}

/**
 * 现在弹会打扰用户：窗口在后台、开着别的对话框/菜单、正在打字或刚有交互。
 */
function shouldHoldPopup(): boolean {
  return (
    document.visibilityState === "hidden" ||
    !focusManager.isFocused() ||
    anotherDialogOpen() ||
    isTextEditableTarget(document.activeElement) ||
    Date.now() - lastInteractionAt < POPUP_IDLE_MS
  );
}

/** 弹出前焦点在哪儿（关掉后放回去）；在页面空白处时是 null */
function focusedElement(): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body
    ? active
    : null;
}

/**
 * 登录后（或启动时已经登录）弹出要提醒的公告（网关标了 popup、还没读的），一次一条：
 * 「我知道了」标为已读；「稍后再看」只是关掉，这次运行里不再弹，下次启动再提醒。
 * 没登录时什么都不做。挂在登录页之后（App.tsx 的 AfterLogin 里）。
 */
export function NoticePopup() {
  const { signedIn, status } = useRelayAccount();
  const userId = status?.user?.id;
  if (!signedIn || !userId) return null;
  // 换了账号：重新开始（第一条也重新等一会儿）
  return <SignedInNoticePopup key={userId} userId={userId} />;
}

function SignedInNoticePopup({ userId }: { userId: number }) {
  const announcements = useAnnouncements();
  const profile = useProfile();
  const { markRead } = useNoticeActions();
  const memory = useSyncExternalStore(subscribePopupMemory, popupMemory);
  const items = announcements.data;
  const shownIds = useMemo(
    () => shownPopupIds(memory, userId),
    [memory, userId],
  );
  const userCreatedAt = profile.data?.createdAt ?? null;
  const queue = useMemo(() => {
    // 每次会话最多自动弹 1 条公告（其余留在铃铛红点中），且需等待用户注册时间加载完成以过滤注册前旧公告
    if (profile.isPending || shownIds.size >= 1) return [];
    return popupQueue(items ?? [], shownIds, userCreatedAt);
  }, [items, profile.isPending, shownIds, userCreatedAt]);
  const [currentId, setCurrentId] = useState<number | null>(null);
  // 关掉后的淡出动画里还画刚才那条（不然先变成空白再消失）
  const [lastShown, setLastShown] = useState<Announcement | null>(null);
  const shownOnce = useRef(false);
  const laterRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const current =
    currentId === null
      ? null
      : (items?.find((item) => item.id === currentId) ?? null);
  const nextId = queue[0]?.id ?? null;
  if (current && current !== lastShown) setLastShown(current);

  useEffect(() => {
    const touch = () => {
      lastInteractionAt = Date.now();
    };
    const opts: AddEventListenerOptions = { capture: true, passive: true };
    window.addEventListener("pointerdown", touch, opts);
    window.addEventListener("keydown", touch, opts);
    window.addEventListener("wheel", touch, opts);
    return () => {
      window.removeEventListener("pointerdown", touch, opts);
      window.removeEventListener("keydown", touch, opts);
      window.removeEventListener("wheel", touch, opts);
    };
  }, []);

  // 一次只弹一条：没在弹、队里还有，等一会儿再弹；窗口在后台、未聚焦、开着别的对话框、正在打字或首次运行说明刚打开时再等等
  useEffect(() => {
    if (currentId !== null || nextId === null) return;
    if (isPopupsDeferredThisSession()) return;
    let timer = 0;
    let held = false;
    const attempt = () => {
      if (isPopupsDeferredThisSession()) return;
      if (shouldHoldPopup()) {
        held = true;
        timer = window.setTimeout(attempt, POPUP_RECHECK_MS);
        return;
      }
      held = false;
      shownOnce.current = true;
      returnFocus.current = focusedElement();
      setCurrentId(nextId);
    };
    timer = window.setTimeout(
      attempt,
      shownOnce.current ? NEXT_POPUP_DELAY_MS : FIRST_POPUP_DELAY_MS,
    );
    const unsubscribeFocus = focusManager.subscribe((focused) => {
      if (held && focused !== false && !shouldHoldPopup()) {
        window.clearTimeout(timer);
        attempt();
      }
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribeFocus();
    };
  }, [currentId, nextId]);

  // 弹着的那条刷新后没了（下线了）：关掉，接着弹下一条
  useEffect(() => {
    if (currentId !== null && items && current === null) setCurrentId(null);
  }, [currentId, items, current]);

  const close = (acknowledge: boolean) => {
    if (!current) return;
    rememberPopup(userId, current.id);
    setCurrentId(null);
    // 先关掉再标：不用等网关（没标上时会提示，下次启动还会弹）
    if (acknowledge) void markRead(current.id);
  };

  const shown = current ?? lastShown;
  const others = shown
    ? queue.filter((item) => item.id !== shown.id).length
    : 0;

  return (
    <Dialog
      open={current !== null}
      onOpenChange={(open) => {
        if (!open) close(false);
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
        {shown && (
          <PopupBody
            notice={shown}
            others={others}
            laterRef={laterRef}
            onLater={() => close(false)}
            onAcknowledge={() => close(true)}
          />
        )}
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
