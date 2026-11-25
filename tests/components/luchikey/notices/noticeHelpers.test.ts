import { describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";
import {
  badgeText,
  unreadIds,
  withReadAt,
} from "@/components/luchikey/notices/noticeModel";
import {
  popupMemory,
  rememberPopup,
  shownPopupIds,
  subscribePopupMemory,
} from "@/components/luchikey/notices/noticeSession";
import {
  formatNoticeDate,
  noticeTimeLabel,
  relativeNoticeTime,
} from "@/components/luchikey/notices/noticeTime";
import { notice, readNotice } from "./noticeFixtures";

/** 只把键原样返回的 t（「刚刚」走文案，别的走 Intl） */
const t = ((key: string) => key) as unknown as TFunction;

describe("noticeModel", () => {
  it("caps the badge at 99+", () => {
    expect(badgeText(1)).toBe("1");
    expect(badgeText(99)).toBe("99");
    expect(badgeText(100)).toBe("99+");
  });

  it("lists unread ids in order", () => {
    expect(unreadIds([notice(3), readNotice(2), notice(1)])).toEqual([3, 1]);
    expect(unreadIds(undefined)).toEqual([]);
  });

  it("changes read times without touching the original list", () => {
    const items = [notice(2), notice(1)];
    const next = withReadAt(items, [1], "2026-11-25T00:00:00Z");
    expect(next.map((item) => item.readAt)).toEqual([
      null,
      "2026-11-25T00:00:00Z",
    ]);
    expect(items[1].readAt).toBeNull();
    // 没改的那条还是原来的对象，改了的是新对象
    expect(next[0]).toBe(items[0]);
    expect(next[1]).not.toBe(items[1]);
    expect(withReadAt(next, [1], null)[1].readAt).toBeNull();
  });
});

describe("noticeTime", () => {
  // 本地时间的中午：「昨天」不受时区影响
  const now = new Date(2026, 10, 25, 12, 0).getTime();
  const ago = (ms: number) => new Date(now - ms).toISOString();

  it("says just now within a minute, also when the gateway clock runs ahead", () => {
    expect(relativeNoticeTime(ago(30_000), "en", t, now)).toBe(
      "luchikey.notices.justNow",
    );
    expect(relativeNoticeTime(ago(-5 * 60_000), "en", t, now)).toBe(
      "luchikey.notices.justNow",
    );
  });

  it("uses minutes, hours and days within a week", () => {
    expect(relativeNoticeTime(ago(25 * 60_000), "en", t, now)).toBe(
      "25 minutes ago",
    );
    expect(relativeNoticeTime(ago(3 * 3_600_000), "en", t, now)).toBe(
      "3 hours ago",
    );
    const yesterday = new Date(2026, 10, 24, 9, 0).toISOString();
    expect(relativeNoticeTime(yesterday, "en", t, now)).toBe("yesterday");
  });

  it("falls back to the date after a week and keeps unreadable values", () => {
    const old = new Date(2026, 10, 10, 9, 0).toISOString();
    expect(relativeNoticeTime(old, "en", t, now)).toBeNull();
    expect(noticeTimeLabel(old, "en", t, now)).toBe(
      formatNoticeDate(old, "en"),
    );
    expect(relativeNoticeTime("不是时间", "en", t, now)).toBeNull();
    expect(noticeTimeLabel("不是时间", "en", t, now)).toBe("不是时间");
  });
});

describe("noticeSession", () => {
  it("remembers shown popups per account and tells subscribers once", () => {
    const listener = vi.fn();
    const unsubscribe = subscribePopupMemory(listener);
    const before = popupMemory();
    rememberPopup(901, 5);
    rememberPopup(901, 5);
    rememberPopup(902, 6);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(popupMemory()).not.toBe(before);
    expect([...shownPopupIds(popupMemory(), 901)]).toEqual([5]);
    expect([...shownPopupIds(popupMemory(), 902)]).toEqual([6]);
    expect([...shownPopupIds(popupMemory(), 903)]).toEqual([]);
    // 没变时给的是同一个对象（useSyncExternalStore 要求）
    expect(popupMemory()).toBe(popupMemory());
    unsubscribe();
    rememberPopup(901, 7);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
