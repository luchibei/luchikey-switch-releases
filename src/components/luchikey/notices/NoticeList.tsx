import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { CheckCheck, Megaphone, RotateCw } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  IconCircleButton,
  PillButton,
} from "@/components/luchikey/kit";
import type { Announcement } from "@/lib/api/relayNotices";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { useAnnouncements } from "../account/supportQueries";
import {
  NoticeEmptyState,
  NoticeRow,
  NoticeRowsSkeleton,
} from "./NoticeListParts";
import { cachedMarkdownPreview } from "./noticeMarkdownPreview";
import { isUnread, unreadIds } from "./noticeModel";
import { useNoticeActions } from "./useNoticeActions";

export interface NoticeListProps {
  onlyUnread: boolean;
  onOnlyUnreadChange: (value: boolean) => void;
  /** 这次打开里点开读过的：「只看未读」时也留在列表里，不会一读就从眼前消失 */
  keepIds: ReadonlySet<number>;
  /** 从详情回来：焦点放回这一条 */
  focusId: number | null;
  /** 列表滚到了哪儿（看完详情回来接着往下看） */
  scrollTop: MutableRefObject<number>;
  /** 点开一条；`ids` 是当时列表里的顺序（详情里的「上一条 / 下一条」按它走） */
  onOpen: (id: number, ids: readonly number[]) => void;
  onClose: () => void;
  /** 列表（或空状态）上面放的内容（如「待抽奖」），跟着列表一起滚 */
  top?: ReactNode;
}

const FILTER_CLASS =
  "h-8 rounded-full px-3.5 text-[12.5px] font-bold motion-safe:transition-colors";

/** 公告列表：未读在前（网关的顺序），「只看未读」「全部已读」、刷新，点一条看详情 */
export function NoticeList({
  onlyUnread,
  onOnlyUnreadChange,
  keepIds,
  focusId,
  scrollTop,
  onOpen,
  onClose,
  top,
}: NoticeListProps) {
  const { t } = useTranslation();
  const announcements = useAnnouncements();
  const items = announcements.data;
  const unread = unreadIds(items);
  const visible = useMemo(
    () =>
      (items ?? []).filter(
        (item) => !onlyUnread || isUnread(item) || keepIds.has(item.id),
      ),
    [items, onlyUnread, keepIds],
  );

  return (
    <>
      <DialogHeading
        icon={Megaphone}
        tone="amber"
        title={t("luchikey.notices.title")}
        description={
          unread.length > 0
            ? t("luchikey.notices.subtitleUnread", { n: unread.length })
            : t("luchikey.notices.subtitle")
        }
      />
      {items && (
        <ListToolbar
          hasItems={items.length > 0}
          unread={unread}
          onlyUnread={onlyUnread}
          onOnlyUnreadChange={onOnlyUnreadChange}
        />
      )}
      <ListArea
        visible={visible}
        hasItems={(items?.length ?? 0) > 0}
        focusId={focusId}
        scrollTop={scrollTop}
        onOpen={onOpen}
        onShowAll={() => onOnlyUnreadChange(false)}
        top={top}
      />
      <DialogActions>
        <PillButton variant="muted" onClick={onClose}>
          {t("common.close")}
        </PillButton>
      </DialogActions>
    </>
  );
}

/** 「只看未读」、「全部已读」（有未读时）、刷新 */
function ListToolbar({
  hasItems,
  unread,
  onlyUnread,
  onOnlyUnreadChange,
}: {
  hasItems: boolean;
  unread: readonly number[];
  onlyUnread: boolean;
  onOnlyUnreadChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const announcements = useAnnouncements();
  const { markAllRead } = useNoticeActions();
  const [marking, setMarking] = useState(false);
  const markingRef = useRef(false);

  const markAll = async () => {
    if (markingRef.current) return;
    markingRef.current = true;
    setMarking(true);
    try {
      await markAllRead(unread);
    } finally {
      markingRef.current = false;
      setMarking(false);
    }
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 px-7 pb-2 pt-1">
      {hasItems && (
        <button
          type="button"
          aria-pressed={onlyUnread}
          onClick={() => onOnlyUnreadChange(!onlyUnread)}
          className={cn(
            "lk-choice",
            FILTER_CLASS,
            onlyUnread
              ? "bg-[var(--lk-navy)] text-[var(--lk-navy-fg)] hover:bg-[var(--lk-navy-hover)]"
              : "bg-[var(--lk-fill)] text-[var(--lk-ink-2)] hover:bg-[var(--lk-fill-hover)]",
          )}
        >
          {t("luchikey.notices.onlyUnread")}
        </button>
      )}
      <div className="ms-auto flex items-center gap-2">
        {/* 标的过程中界面上已经全改成已读了：按钮留着转圈，标完再收起 */}
        {(unread.length > 0 || marking) && (
          <PillButton
            size="sm"
            variant="soft"
            icon={CheckCheck}
            loading={marking}
            onClick={() => void markAll()}
          >
            {t("luchikey.notices.markAllRead")}
          </PillButton>
        )}
        <IconCircleButton
          icon={RotateCw}
          size={32}
          variant="soft"
          aria-label={t("luchikey.notices.refresh")}
          loading={announcements.isRefetching}
          onClick={() => void announcements.refetch()}
        />
      </div>
    </div>
  );
}

/** 列表那一块（窗口矮时只滚这一块，标题和按钮一直看得见） */
function ListArea({
  visible,
  hasItems,
  focusId,
  scrollTop,
  onOpen,
  onShowAll,
  top,
}: {
  visible: readonly Announcement[];
  hasItems: boolean;
  focusId: number | null;
  scrollTop: MutableRefObject<number>;
  onOpen: (id: number, ids: readonly number[]) => void;
  onShowAll: () => void;
  top?: ReactNode;
}) {
  const { t } = useTranslation();
  const announcements = useAnnouncements();
  const scrollRef = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const previews = useMemo(
    () =>
      new Map(
        visible.map((item): [number, string] => [
          item.id,
          cachedMarkdownPreview(item.content),
        ]),
      ),
    [visible],
  );
  const ids = useMemo(() => visible.map((item) => item.id), [visible]);

  // 从详情回来：滚回原来的位置，焦点放回刚才那一条（列表变空时落回空状态按钮或滚动容器，避免落回 body）
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (restored.current || !element) return;
    if (visible.length === 0) {
      if (focusId !== null && announcements.data !== undefined) {
        restored.current = true;
        element.scrollTop = scrollTop.current;
        const fallback =
          element.querySelector<HTMLElement>(
            "button:not([disabled]), [href], [tabindex]:not([tabindex='-1'])",
          ) ?? element;
        fallback.focus();
      }
      return;
    }
    restored.current = true;
    element.scrollTop = scrollTop.current;
    if (focusId !== null) {
      const target =
        element.querySelector<HTMLElement>(`[data-notice-id="${focusId}"]`) ??
        element;
      target.focus();
    }
  }, [announcements.data, focusId, scrollTop, visible.length]);

  const content =
    announcements.data === undefined ? (
      announcements.isError ? null : (
        <NoticeRowsSkeleton />
      )
    ) : !hasItems ? (
      <NoticeEmptyState
        title={t("luchikey.notices.empty")}
        hint={t("luchikey.notices.emptyHint")}
      />
    ) : visible.length === 0 ? (
      <NoticeEmptyState title={t("luchikey.notices.emptyUnread")}>
        <PillButton variant="soft" size="sm" onClick={onShowAll}>
          {t("luchikey.notices.showAll")}
        </PillButton>
      </NoticeEmptyState>
    ) : (
      <ul
        aria-label={t("luchikey.notices.listLabel")}
        className="m-0 flex list-none flex-col gap-2 p-0"
      >
        {visible.map((notice) => (
          <NoticeRow
            key={notice.id}
            notice={notice}
            preview={previews.get(notice.id) ?? ""}
            onOpen={() => onOpen(notice.id, ids)}
          />
        ))}
      </ul>
    );

  return (
    <div
      ref={scrollRef}
      tabIndex={-1}
      onScroll={(event) => {
        scrollTop.current = event.currentTarget.scrollTop;
      }}
      className="min-h-0 flex-auto overflow-y-auto px-7 py-2 focus:outline-none"
    >
      {top}
      {announcements.isError && (
        <ListError
          announcements={announcements}
          hasData={announcements.data !== undefined}
        />
      )}
      {content}
    </div>
  );
}

/**
 * 没取到：说原因、给重试；手上有旧的列表时照样显示旧的。用外面那份查询（不自己再订一份：
 * 出错后才挂上来的新订阅会马上重取一次，提示一闪就没了）。
 */
function ListError({
  announcements,
  hasData,
}: {
  announcements: ReturnType<typeof useAnnouncements>;
  hasData: boolean;
}) {
  const { t } = useTranslation();
  const error = relayErrorMessage(t, announcements.error);
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <FormErrorAlert>
        {hasData
          ? t("luchikey.notices.refreshFailed", { error })
          : t("luchikey.notices.loadFailed", { error })}
      </FormErrorAlert>
      <PillButton
        size="sm"
        variant="outline"
        icon={RotateCw}
        loading={announcements.isFetching}
        onClick={() => void announcements.refetch()}
      >
        {t("luchikey.home.retry")}
      </PillButton>
    </div>
  );
}
