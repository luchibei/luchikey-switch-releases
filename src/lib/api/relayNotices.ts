import { z } from "zod";
import { isRelayError } from "./relayAccount";
import { bool, list, num, optionalStr, relayCall, str } from "./relayGateway";

/**
 * 公告（网关 `GET /announcements`、`POST /announcements/:id/read`）。
 *
 * 网关只回这个用户现在看得到的公告（按余额、订阅、指定用户投放，到期即下线），未读在前、
 * 新的在前，最多 200 条，不分页。正文是 Markdown（可能夹着 HTML），网关不清洗：界面只能按
 * 纯文本 / 安全的 Markdown 子集显示，链接走系统浏览器。`notify_mode = popup` 的公告在登录后
 * 弹出来，标了已读才不再弹。
 */
const AnnouncementSchema = z
  .object({
    id: num(),
    title: str(),
    content: str(),
    notify_mode: z.string().nullish(),
    show_in_header: bool(),
    starts_at: optionalStr(),
    ends_at: optionalStr(),
    read_at: optionalStr(),
    created_at: str(),
    updated_at: optionalStr(),
  })
  .transform((item) => ({
    id: item.id,
    title: item.title,
    content: item.content,
    /** 要弹窗提醒（没标已读前每次启动弹一次） */
    popup: item.notify_mode === "popup",
    /** 是否在顶栏轮播展示（Post-12-19 线上公告字段） */
    showInHeader: item.show_in_header,
    readAt: item.read_at,
    createdAt: item.created_at,
    updatedAt: item.updated_at,
    startsAt: item.starts_at,
    endsAt: item.ends_at,
  }));

type ParsedAnnouncement = z.output<typeof AnnouncementSchema>;

/** `startsAt` 与 `showInHeader` 标为可选，避免测试夹具或旧构造器遗漏字段 */
export type Announcement = Omit<
  ParsedAnnouncement,
  "startsAt" | "showInHeader"
> & {
  startsAt?: string | null;
  showInHeader?: boolean;
};

const AnnouncementListSchema = list(AnnouncementSchema).transform((items) =>
  items.filter((item) => item.id > 0),
);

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

export const noticesApi = {
  list: () => relayCall("announcements.list", AnnouncementListSchema),

  markRead: async (id: number): Promise<void> => {
    try {
      await relayCall("announcements.read", z.unknown(), {
        path: { id: String(id) },
      });
    } catch (error) {
      // 404：已经下线、或者不再对这个用户显示，当作标好了
      if (isRelayError(error) && error.kind === "notFound") return;
      throw error;
    }
  },
};

/**
 * 全部已读：每条单独标，同时最多 4 条。返回没标上的 id 和第一个错误。
 * 限流或登录没了时剩下的不再发（都算没标上）。
 */
export async function markAllRead(
  ids: readonly number[],
  markRead: (id: number) => Promise<void> = noticesApi.markRead,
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
