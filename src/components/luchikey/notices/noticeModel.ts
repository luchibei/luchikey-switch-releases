import type { Announcement } from "@/lib/api/relayNotices";

/** 公告列表的小工具：未读、角标上的数字、改已读时间（都返回新对象，不改原来的） */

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
