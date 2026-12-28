import {
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { focusManager } from "@tanstack/react-query";
import type { Announcement } from "@/lib/api/relayNotices";
import { isTextEditableTarget } from "@/utils/domUtils";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useProfile } from "../account/accountQueries";
import { useAnnouncements } from "../account/supportQueries";
import { popupQueue } from "./noticeModel";
import {
  isPopupsDeferredThisSession,
  popupMemory,
  rememberPopup,
  shownPopupIds,
  subscribePopupMemory,
} from "./noticeSession";
import {
  FIRST_POPUP_DELAY_MS,
  NEXT_POPUP_DELAY_MS,
  POPUP_IDLE_MS,
  POPUP_RECHECK_MS,
} from "./popupTiming";
import { useNoticeActions } from "./useNoticeActions";

const NoticePopupDialog = lazy(() =>
  import("./NoticePopupDialog").then((m) => ({ default: m.NoticePopupDialog })),
);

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
 * 对话框与 Markdown 渲染正文按需懒加载，有待弹公告时才下载。
 */
export function NoticePopup() {
  const { signedIn, status } = useRelayAccount();
  const userId = status?.user?.id;
  if (!signedIn || !userId) return null;
  // 换了账号：重新开始（第一条也重新等一会儿）
  return <SignedInNoticePopup key={userId} userId={userId} />;
}

function SignedInNoticePopup({ userId }: { userId: number }) {
  // 登录后常驻挂载，作为全局唯一的公告定时轮询拥有者（铃铛与弹窗列表共享缓存，不重复挂轮询）
  const announcements = useAnnouncements({ poll: true });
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
    // 每次会话最多自动弹 1 条公告（其余留在铃铛红点中），且需等待用户资料加载成功以过滤注册前旧公告
    if (!profile.data || shownIds.size >= 1) return [];
    return popupQueue(items ?? [], shownIds, userCreatedAt);
  }, [items, profile.data, shownIds, userCreatedAt]);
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
  if (!shown) return null;

  const others = queue.filter((item) => item.id !== shown.id).length;

  return (
    <Suspense fallback={null}>
      <NoticePopupDialog
        open={current !== null}
        notice={shown}
        others={others}
        laterRef={laterRef}
        returnFocus={returnFocus}
        onLater={() => close(false)}
        onAcknowledge={() => close(true)}
      />
    </Suspense>
  );
}
