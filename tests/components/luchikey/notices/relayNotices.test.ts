import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { notice, pause, readNotice, relayError } from "./noticeFixtures";

const relayCall = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/relayGateway", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayGateway")>()),
  relayCall,
}));

import {
  headerAnnouncements,
  markAllRead,
  noticesApi,
  popupQueue,
} from "@/lib/api/relayNotices";

/** 网关原样回的数据：按接口自己的格式校验（和真的 relayCall 一样） */
function respondWith(data: unknown) {
  relayCall.mockImplementation((_endpoint: string, schema: z.ZodType) =>
    Promise.resolve(schema.parse(data)),
  );
}

beforeEach(() => {
  relayCall.mockReset();
});

describe("noticesApi", () => {
  it("reads the gateway's announcements, keeping every field the UI needs", async () => {
    respondWith([
      {
        id: 3,
        title: "维护通知",
        content: "**今晚**维护",
        notify_mode: "popup",
        show_in_header: true,
        starts_at: "2026-11-24T00:00:00Z",
        ends_at: "2026-12-01T00:00:00Z",
        created_at: "2026-11-24T01:00:00Z",
        updated_at: "2026-11-24T02:00:00Z",
      },
      {
        id: 2,
        title: "已读的",
        content: "x",
        notify_mode: "silent",
        read_at: "2026-11-24T03:00:00Z",
        created_at: "2026-11-23T01:00:00Z",
      },
      {
        id: "1",
        title: null,
        content: "y",
        created_at: "2026-11-22T01:00:00Z",
      },
      {
        id: 0,
        title: "坏的",
        content: "z",
        created_at: "2026-11-21T01:00:00Z",
      },
    ]);
    const items = await noticesApi.list();
    expect(relayCall).toHaveBeenCalledWith(
      "announcements.list",
      expect.anything(),
    );
    expect(items).toEqual([
      {
        id: 3,
        title: "维护通知",
        content: "**今晚**维护",
        popup: true,
        showInHeader: true,
        readAt: null,
        createdAt: "2026-11-24T01:00:00Z",
        updatedAt: "2026-11-24T02:00:00Z",
        startsAt: "2026-11-24T00:00:00Z",
        endsAt: "2026-12-01T00:00:00Z",
      },
      {
        id: 2,
        title: "已读的",
        content: "x",
        popup: false,
        showInHeader: false,
        readAt: "2026-11-24T03:00:00Z",
        createdAt: "2026-11-23T01:00:00Z",
        updatedAt: null,
        startsAt: null,
        endsAt: null,
      },
      {
        id: 1,
        title: "",
        content: "y",
        popup: false,
        showInHeader: false,
        readAt: null,
        createdAt: "2026-11-22T01:00:00Z",
        updatedAt: null,
        startsAt: null,
        endsAt: null,
      },
    ]);
  });

  it("filters show_in_header announcements, excludes expired ones, and sorts descending by id (P1-6)", () => {
    const now = Date.parse("2026-12-21T12:00:00Z");
    const items = [
      notice(1, { showInHeader: true, endsAt: "2026-12-22T00:00:00Z" }),
      notice(5, { showInHeader: true, endsAt: null }),
      notice(3, { showInHeader: true, endsAt: "2026-12-20T00:00:00Z" }),
      notice(8, { showInHeader: false, endsAt: null }),
    ];
    expect(headerAnnouncements(items, now).map((item) => item.id)).toEqual([
      5, 1,
    ]);
  });

  it("marks one read and treats a notice that went away as read", async () => {
    relayCall.mockResolvedValue({ message: "ok" });
    await noticesApi.markRead(5);
    expect(relayCall).toHaveBeenCalledWith(
      "announcements.read",
      expect.anything(),
      { path: { id: "5" } },
    );

    relayCall.mockRejectedValue(relayError("notFound", { status: 404 }));
    await expect(noticesApi.markRead(6)).resolves.toBeUndefined();

    const offline = relayError("network");
    relayCall.mockRejectedValue(offline);
    await expect(noticesApi.markRead(7)).rejects.toBe(offline);
  });
});

describe("markAllRead", () => {
  it("marks each id once, at most four at a time, and collects the failures", async () => {
    let active = 0;
    let peak = 0;
    const markRead = vi.fn(async (id: number) => {
      active += 1;
      peak = Math.max(peak, active);
      await pause(5);
      active -= 1;
      if (id === 4) throw relayError("server");
    });
    const result = await markAllRead([1, 2, 3, 4, 5, 6, 7, 8, 9, 2], markRead);
    expect(markRead).toHaveBeenCalledTimes(9);
    expect(peak).toBe(4);
    expect(result.failed).toEqual([4]);
    expect(result.error).toMatchObject({ kind: "server" });

    const clean = await markAllRead(
      [1, 2],
      vi.fn().mockResolvedValue(undefined),
    );
    expect(clean).toEqual({ failed: [], error: null });
  });

  it.each(["rateLimited", "sessionExpired", "notSignedIn"] as const)(
    "stops sending after %s and counts the rest as not marked",
    async (kind) => {
      const markRead = vi.fn(async (id: number) => {
        if (id === 1) throw relayError(kind);
        await pause(5);
      });
      const result = await markAllRead([1, 2, 3, 4, 5, 6, 7, 8], markRead);
      // 前 4 条已经同时发出去了，后面的不再发
      expect(markRead).toHaveBeenCalledTimes(4);
      expect([...result.failed].sort((a, b) => a - b)).toEqual([1, 5, 6, 7, 8]);
      expect(result.error).toMatchObject({ kind });
    },
  );
});

describe("popupQueue", () => {
  it("keeps unread popup notices that were not shown in this run", () => {
    const items = [
      notice(1, { popup: true }),
      readNotice(2, { popup: true }),
      notice(3),
      notice(4, { popup: true }),
      notice(5, { popup: true }),
    ];
    expect(popupQueue(items, new Set([4])).map((item) => item.id)).toEqual([
      1, 5,
    ]);
  });

  it("filters out historical popups older than or equal to user.createdAt unless updated or scheduled later", () => {
    const userCreatedAt = "2026-11-20T00:00:00Z";
    const items = [
      notice(1, { popup: true, createdAt: "2026-11-10T00:00:00Z" }),
      notice(2, { popup: true, createdAt: "2026-11-20T00:00:00Z" }),
      notice(3, {
        popup: true,
        createdAt: "2026-11-10T00:00:00Z",
        updatedAt: "2026-11-21T00:00:00Z",
      }),
      notice(4, {
        popup: true,
        createdAt: "2026-11-10T00:00:00Z",
        startsAt: "2026-11-25T00:00:00Z",
      }),
      notice(5, { popup: true, createdAt: "2026-11-22T00:00:00Z" }),
    ];
    expect(
      popupQueue(items, new Set(), userCreatedAt).map((item) => item.id),
    ).toEqual([3, 4, 5]);
    // 无法解析用户注册时间时保守放行
    expect(popupQueue(items, new Set(), "invalid-date")).toHaveLength(5);
  });
});
