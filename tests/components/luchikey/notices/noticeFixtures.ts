import type { RelayAccountStatus, RelayError } from "@/lib/api/relayAccount";
import type { Announcement } from "@/lib/api/relayNotices";

/** 公告测试共用的数据：一条公告、登录状态、网关错误 */

export function notice(
  id: number,
  extra: Partial<Announcement> = {},
): Announcement {
  return {
    id,
    title: `公告 ${id}`,
    content: `第 ${id} 条公告的正文`,
    popup: false,
    readAt: null,
    createdAt: "2026-11-10T04:00:00Z",
    updatedAt: null,
    endsAt: null,
    ...extra,
  };
}

/** 已读的一条（已读时间随便给一个） */
export function readNotice(
  id: number,
  extra: Partial<Announcement> = {},
): Announcement {
  return notice(id, { readAt: "2026-11-11T04:00:00Z", ...extra });
}

export function signedIn(userId = 1): RelayAccountStatus {
  return {
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: userId, email: `user${userId}@example.com`, username: "" },
  };
}

export function relayError(
  kind: RelayError["kind"],
  extra: Partial<RelayError> = {},
): RelayError {
  return { kind, message: `${kind} error`, ...extra };
}

/** 等 `ms` 毫秒（看看会不会多弹出一个对话框） */
export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
