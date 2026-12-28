import { isRelayError } from "@/lib/api/relayAccount";
import type { Announcement } from "@/lib/api/relayNotices";

/** 公告列表的小工具：未读、角标上的数字、改已读时间、筛选弹窗与顶栏轮播（零 zod，不拖慢首屏） */

/** 标已读同时最多发几个（网关没有「全部已读」的接口，只能一条条标） */
const MARK_ALL_CONCURRENCY = 4;

/** 碰到这些错误时剩下的不再发：限流了越发越久，登录没了发多少都是同样的错 */
function stopsMarkingAll(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.kind === "rateLimited" ||
      error.kind === "sessionExpired" ||
      error.kind === "notSignedIn")
  );
}

export interface MarkAllReadResult {
  /** 没标上的 id（全标上时是空列表；中途停下时没发的也算在里面） */
  failed: number[];
  /** 碰到的第一个错误（全标上时是 null），界面按它提示、处理登录失效 */
  error: unknown;
}

export async function markAllReadWith(
  ids: readonly number[],
  markRead: (id: number) => Promise<void>,
  shouldStop?: () => boolean,
): Promise<MarkAllReadResult> {
  const queue = [...new Set(ids)];
  const failed: number[] = [];
  const errors: unknown[] = [];
  let stopped = false;
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      if (stopped || shouldStop?.()) {
        stopped = true;
        failed.push(id);
        continue;
      }
      try {
        await markRead(id);
      } catch (error) {
        failed.push(id);
        errors.push(error);
        if (stopsMarkingAll(error) || shouldStop?.()) stopped = true;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(MARK_ALL_CONCURRENCY, queue.length) }, () =>
      worker(),
    ),
  );
  return { failed, error: errors.length > 0 ? errors[0] : null };
}

function parseTimeMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** 公告是否晚于用户注册时间（用于判断是否应自动弹窗；无法解析时保守放行） */
export function isAnnouncementAfterUserCreated(
  item: Pick<Announcement, "createdAt" | "updatedAt" | "startsAt">,
  userCreatedAt: string | null | undefined,
): boolean {
  const userMs = parseTimeMs(userCreatedAt);
  if (userMs === null) return true;
  const timestamps = [
    parseTimeMs(item.createdAt),
    parseTimeMs(item.updatedAt),
    parseTimeMs(item.startsAt),
  ].filter((ms): ms is number => ms !== null);
  if (timestamps.length === 0) return true;
  return Math.max(...timestamps) > userMs;
}

/** 未读、要弹窗、这次运行还没弹过（且晚于用户注册时间）的公告（按网关的顺序） */
export function popupQueue(
  items: readonly Announcement[],
  shown: ReadonlySet<number>,
  userCreatedAt?: string | null,
): Announcement[] {
  return items.filter(
    (item) =>
      item.popup &&
      item.readAt === null &&
      !shown.has(item.id) &&
      isAnnouncementAfterUserCreated(item, userCreatedAt),
  );
}

/** 顶栏轮播公告：开启 `show_in_header` 且尚未过期的公告，按 `id` 降序排列 */
export function headerAnnouncements(
  items: readonly Announcement[],
  nowMs: number = Date.now(),
): Announcement[] {
  return items
    .filter((item) => {
      if (item.showInHeader !== true) return false;
      const endsMs = parseTimeMs(item.endsAt);
      return endsMs === null || endsMs > nowMs;
    })
    .sort((a, b) => b.id - a.id);
}

export function isUnread(item: Announcement): boolean {
  return item.readAt === null;
}

export function unreadIds(
  items: readonly Announcement[] | undefined,
): number[] {
  return (items ?? []).filter(isUnread).map((item) => item.id);
}

/** 角标最多写到 99+ */
export function badgeText(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/** 把这些 id 的已读时间改成 `readAt`（null = 改回未读） */
export function withReadAt(
  items: readonly Announcement[],
  ids: readonly number[],
  readAt: string | null,
): Announcement[] {
  const targets = new Set(ids);
  return items.map((item) =>
    targets.has(item.id) ? { ...item, readAt } : item,
  );
}
