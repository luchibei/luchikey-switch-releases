import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Megaphone, X } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { Announcement } from "@/lib/api/relayNotices";
import {
  isWindowVisible,
  subscribeWindowVisibility,
} from "@/lib/windowActivity";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useAnnouncements } from "../account/supportQueries";
import { NoticeDetail } from "./NoticeDetail";
import { cachedMarkdownPreview } from "./noticeMarkdownPreview";
import { headerAnnouncements, isUnread } from "./noticeModel";
import { useNoticeActions } from "./useNoticeActions";

/** 多条顶栏公告的自动轮播间隔（毫秒） */
const ROTATE_INTERVAL_MS = 8_000;
const DISMISSED_STORAGE_PREFIX = "luchikey:header-notices-dismissed:";
const MAX_TIMEOUT_MS = 2_147_483_647;
const dismissedMemoryFallback = new Map<number, Set<number>>();

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)
  );
}

function readDismissedIds(userId: number): Set<number> {
  const key = `${DISMISSED_STORAGE_PREFIX}${userId}`;
  try {
    const raw = window.sessionStorage?.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const ids = parsed.filter(
          (id): id is number =>
            typeof id === "number" && Number.isInteger(id) && id > 0,
        );
        return new Set(ids);
      }
    }
  } catch {
    // 禁用 sessionStorage 时退回内存集合
  }
  return new Set(dismissedMemoryFallback.get(userId) ?? []);
}

function writeDismissedIds(userId: number, ids: ReadonlySet<number>): void {
  dismissedMemoryFallback.set(userId, new Set(ids));
  const key = `${DISMISSED_STORAGE_PREFIX}${userId}`;
  try {
    window.sessionStorage?.setItem(key, JSON.stringify([...ids]));
  } catch {
    // ignore
  }
}

/** 测试辅助：清理内存里的顶栏收起记录 */
export function resetAnnouncementTickerDismissedForTest(): void {
  dismissedMemoryFallback.clear();
}

function tickerSummary(item: Announcement): string {
  const preview = cachedMarkdownPreview(item.content).trim();
  if (!preview || preview === item.title.trim()) return "";
  const chars = Array.from(preview);
  return chars.length > 48
    ? `${chars.slice(0, 48).join("").trimEnd()}…`
    : preview;
}

export interface AnnouncementTickerProps {
  /** 被更高优先级壳层横幅暂压时隐藏条幅，仍保持公告计数同步与已打开详情窗可见 */
  suppressed?: boolean;
  /** 通知外层壳层当前活跃广播公告数，用于优先级单槽位决定是否展示「更多」 */
  onActiveCountChange?: (count: number) => void;
}

/**
 * 顶栏广播公告条（Post-12-19 `show_in_header`）：
 * - 仅展示开启 `show_in_header` 且未过期的公告（按 `id` 降序轮播）；
 * - 尊重 `prefers-reduced-motion`、窗口隐藏/悬停/聚焦时暂停轮播；
 * - 支持点击直接查看全文并标已读、支持按条在当前会话内临时收起（不影响铃铛列表）。
 */
export function AnnouncementTicker({
  suppressed = false,
  onActiveCountChange,
}: AnnouncementTickerProps = {}) {
  const { signedIn, status } = useRelayAccount();
  const userId = status?.user?.id;

  useEffect(() => {
    if (!signedIn || !userId) {
      onActiveCountChange?.(0);
    }
  }, [signedIn, userId, onActiveCountChange]);

  if (!signedIn || !userId) return null;
  return (
    <SignedInAnnouncementTicker
      key={userId}
      userId={userId}
      suppressed={suppressed}
      onActiveCountChange={onActiveCountChange}
    />
  );
}

function SignedInAnnouncementTicker({
  userId,
  suppressed,
  onActiveCountChange,
}: {
  userId: number;
  suppressed: boolean;
  onActiveCountChange?: (count: number) => void;
}) {
  const { t } = useTranslation();
  const announcements = useAnnouncements();
  const { markRead } = useNoticeActions();
  const [dismissed, setDismissed] = useState<ReadonlySet<number>>(() =>
    readDismissedIds(userId),
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [detailId, setDetailId] = useState<number | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const items = useMemo(() => {
    const active = headerAnnouncements(announcements.data ?? [], nowMs);
    return active.filter((item) => !dismissed.has(item.id));
  }, [announcements.data, nowMs, dismissed]);

  useEffect(() => {
    onActiveCountChange?.(items.length);
  }, [items.length, onActiveCountChange]);

  useEffect(() => {
    return () => {
      onActiveCountChange?.(0);
    };
  }, [onActiveCountChange]);

  // 到期自动下线：立即清除挂起期间已过期的公告，否则挑最早过期的定时刷新 nowMs
  useEffect(() => {
    if (items.length === 0) return;
    const now = Date.now();
    let hasExpired = false;
    let soonest = Infinity;
    for (const item of items) {
      if (!item.endsAt) continue;
      const ms = Date.parse(item.endsAt);
      if (!Number.isFinite(ms)) continue;
      if (ms <= now) {
        hasExpired = true;
      } else if (ms < soonest) {
        soonest = ms;
      }
    }
    if (hasExpired) {
      setNowMs(now);
      return;
    }
    if (!Number.isFinite(soonest)) return;
    const delay = Math.min(Math.max(50, soonest - now), MAX_TIMEOUT_MS);
    const timer = window.setTimeout(() => setNowMs(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [items]);

  // 列表缩短时把下标收口到有效范围
  const safeIndex = items.length > 0 ? index % items.length : 0;
  const current = items[safeIndex] ?? null;

  // 多条公告轮播：窗口隐藏（含原生托盘隐藏）、悬停、聚焦、查看详情或开启减弱动态效果时暂停
  useEffect(() => {
    if (items.length <= 1 || paused || detailId !== null) return;
    if (prefersReducedMotion()) return;
    let timer: number | null = null;
    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const start = () => {
      stop();
      if (!isWindowVisible()) return;
      timer = window.setInterval(() => {
        if (!isWindowVisible()) {
          stop();
          return;
        }
        setIndex((prev) => (prev + 1) % items.length);
      }, ROTATE_INTERVAL_MS);
    };
    start();
    const unsubscribe = subscribeWindowVisibility((visible) => {
      if (visible) start();
      else stop();
    });
    return () => {
      stop();
      unsubscribe();
    };
  }, [items.length, paused, detailId]);

  if (!current && detailId === null) return null;

  const summary = current ? tickerSummary(current) : "";
  const ids = items.map((item) => item.id);

  const openNotice = (id: number) => {
    setDetailId(id);
    const target = items.find((item) => item.id === id);
    if (target && isUnread(target)) {
      void markRead(id);
    }
  };

  const dismissCurrent = () => {
    if (!current) return;
    const next = new Set(dismissed);
    next.add(current.id);
    writeDismissedIds(userId, next);
    setDismissed(next);
    if (detailId === current.id) {
      setDetailId(null);
    }
  };

  const stepNext = () => {
    if (items.length <= 1) return;
    setIndex((prev) => (prev + 1) % items.length);
  };

  return (
    <>
      {current && !suppressed && (
        <div
          role="region"
          aria-label={t("luchikey.notices.tickerLabel")}
          data-testid="lk-announcement-ticker"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget as Node | null)
            ) {
              setPaused(false);
            }
          }}
          className="flex min-w-0 items-center gap-1.5 rounded-[14px] border border-[color:var(--lk-line)] bg-[var(--lk-badge-blue-bg)] px-2.5 py-1.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-1)]"
        >
          <button
            ref={triggerRef}
            type="button"
            onClick={() => openNotice(current.id)}
            title={current.title || t("luchikey.notices.untitled")}
            className="group flex min-w-0 flex-1 items-center gap-2 rounded-[10px] text-start outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
          >
            <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-[var(--lk-badge-blue-fg)] px-2 text-[11px] font-bold leading-none text-[var(--lk-page)]">
              <Megaphone className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{t("luchikey.notices.tickerBadge")}</span>
            </span>
            <span className="min-w-0 flex-1 truncate">
              <strong className="font-bold text-[var(--lk-ink-1)] group-hover:text-[var(--lk-link)]">
                {current.title || t("luchikey.notices.untitled")}
              </strong>
              {summary && (
                <span className="ms-2 border-s border-[color:var(--lk-line)] ps-2 text-[var(--lk-ink-2)]">
                  {summary}
                </span>
              )}
            </span>
          </button>

          {items.length > 1 && (
            <button
              type="button"
              aria-label={t("luchikey.notices.tickerNext")}
              onClick={stepNext}
              className="lk-num inline-flex h-6 shrink-0 items-center gap-0.5 rounded-full px-1.5 text-[11px] font-semibold text-[var(--lk-ink-3)] motion-safe:transition-colors hover:bg-[var(--lk-fill)] hover:text-[var(--lk-ink-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
            >
              <span>
                {t("luchikey.notices.tickerCounter", {
                  current: safeIndex + 1,
                  total: items.length,
                })}
              </span>
              <ChevronRight className="h-3 w-3" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            aria-label={t("luchikey.notices.tickerDismiss")}
            onClick={dismissCurrent}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--lk-ink-3)] motion-safe:transition-colors hover:bg-[var(--lk-fill)] hover:text-[var(--lk-ink-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      <Dialog
        open={detailId !== null}
        onOpenChange={(open) => {
          if (!open) setDetailId(null);
        }}
      >
        <DialogContent
          className="max-w-[600px]"
          data-testid="lk-announcement-ticker-detail"
          onCloseAutoFocus={(event) => {
            const target = triggerRef.current;
            if (!target?.isConnected) return;
            event.preventDefault();
            target.focus();
          }}
        >
          {detailId !== null && (
            <NoticeDetail
              id={detailId}
              ids={ids}
              onNavigate={openNotice}
              onBack={() => setDetailId(null)}
              onClose={() => setDetailId(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
