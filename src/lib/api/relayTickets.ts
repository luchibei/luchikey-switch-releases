import { z } from "zod";
import { isRelayError } from "./relayAccount";
import {
  bool,
  list,
  num,
  optionalNum,
  optionalStr,
  page,
  relayCall,
  str,
  type Page,
} from "./relayGateway";

/**
 * 工单（网关 `/support-tickets`）。网关关了工单时每个接口都回 403 `SUPPORT_TICKET_DISABLED`；
 * 公开设置里的 `support_ticket_enabled` 决定显不显示入口。消息正文是纯文本，只有 http(s) 链接可以点；
 * 网关支持图片附件（PNG/JPEG/GIF/WebP，鉴权地址 `/api/v1/support-tickets/attachments/{id}`，
 * 桌面端目前展示附件名与大小并引导至网页控制台查看原图）。限制：标题 100 字、正文默认上限 5000 字
 * （网关 `max_message_chars` 可覆写，按码位数）、每人未关闭的最多 `max_open` 张、24 小时最多 10 张、
 * 每分钟最多 5 条消息、每张最多 200 条。
 */
export const TICKET_TITLE_MAX = 100;
export const TICKET_BODY_MAX = 5000;
export const TICKET_PAGE_SIZE = 20;

/** 列表的筛选：全部 / 未关闭 / 已回复 / 已关闭（网关还认 pending、processing，界面不单列） */
export const TICKET_FILTERS = ["all", "open", "replied", "closed"] as const;
export type TicketFilter = (typeof TICKET_FILTERS)[number];

/** 工单状态：待处理、处理中、已回复、已关闭 */
export const TICKET_STATUSES = [
  "pending",
  "processing",
  "replied",
  "closed",
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

const TicketSchema = z
  .object({
    id: num(),
    category: str(),
    title: str(),
    status: str("pending"),
    message_count: num(),
    last_message_at: optionalStr(),
    last_message_role: optionalStr(),
    user_unread: bool(),
    created_at: str(),
    closed_at: optionalStr(),
    closed_by_role: optionalStr(),
  })
  .transform((ticket) => ({
    id: ticket.id,
    category: ticket.category,
    title: ticket.title,
    status: ticket.status,
    messageCount: ticket.message_count,
    lastMessageAt: ticket.last_message_at ?? ticket.created_at,
    /** 最后一条是客服回的 */
    lastFromStaff: ticket.last_message_role === "admin",
    /** 客服回了、用户还没看 */
    unread: ticket.user_unread,
    createdAt: ticket.created_at,
    closedAt: ticket.closed_at,
    /** 谁关的：`user` 或 `admin` */
    closedBy: ticket.closed_by_role,
  }));

export type Ticket = z.output<typeof TicketSchema>;

const AttachmentSchema = z
  .object({
    id: num(),
    ticket_id: optionalNum(),
    message_id: optionalNum(),
    file_name: str(),
    content_type: str(),
    size_bytes: num(),
    url: str(),
    created_at: optionalStr(),
  })
  .transform(
    (attachment): TicketAttachment => ({
      id: attachment.id,
      ...(attachment.ticket_id !== null && attachment.ticket_id > 0
        ? { ticketId: attachment.ticket_id }
        : {}),
      ...(attachment.message_id !== null && attachment.message_id > 0
        ? { messageId: attachment.message_id }
        : {}),
      fileName: attachment.file_name,
      contentType: attachment.content_type,
      sizeBytes: Math.max(0, attachment.size_bytes),
      url: attachment.url,
      ...(attachment.created_at !== null
        ? { createdAt: attachment.created_at }
        : {}),
    }),
  );

export interface TicketAttachment {
  id: number;
  ticketId?: number;
  messageId?: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  /** 网关鉴权相对路径 `/api/v1/support-tickets/attachments/{id}`（无公开 URL，无缩略图端点） */
  url: string;
  createdAt?: string;
}

export interface TicketMessage {
  id: number;
  /** 客服说的（网关不给客服的名字） */
  fromStaff: boolean;
  body: string;
  attachments?: TicketAttachment[];
  createdAt: string;
}

const MessageSchema = z
  .object({
    id: num(),
    author_role: str("user"),
    body: str(),
    attachments: list(AttachmentSchema),
    created_at: str(),
  })
  .transform(
    (message): TicketMessage => ({
      id: message.id,
      /** 客服说的（网关不给客服的名字） */
      fromStaff: message.author_role === "admin",
      body: message.body,
      ...(message.attachments.length > 0
        ? { attachments: message.attachments }
        : {}),
      createdAt: message.created_at,
    }),
  );

/** 消息时间 → 毫秒数；认不出的排在最前（不打乱其余的顺序） */
function messageTime(value: string): number {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

const TicketDetailSchema = z
  .object({ ticket: TicketSchema, messages: list(MessageSchema) })
  .transform((detail) => ({
    ticket: detail.ticket,
    // 旧的在前：按时间比（时间写法不一定一样，不能按字符串比），同一时刻按编号
    messages: [...detail.messages].sort(
      (a, b) =>
        messageTime(a.createdAt) - messageTime(b.createdAt) || a.id - b.id,
    ),
  }));

export type TicketDetail = z.output<typeof TicketDetailSchema>;

export interface TicketSummary {
  unreadCount: number;
  openCount: number;
  maxOpen: number;
  categories: string[];
  /** 管理员写的提交须知（多行纯文本） */
  notice: string;
  /** 是否被管理员永久禁用工单写操作 */
  banned?: boolean;
  /** 临时禁用截止时间（RFC 3339） */
  tempBannedUntil?: string | null;
  /** 网关配置的单条消息最大字符数（按码位数） */
  maxMessageChars?: number;
  /** 单张附件最大字节数 */
  attachmentMaxBytes?: number;
  /** 单条消息最多附件数 */
  attachmentMaxPerMessage?: number;
}

const SummarySchema = z
  .object({
    unread_count: num(),
    open_count: num(),
    max_open: num(5),
    categories: list(z.string()),
    notice: str(),
    banned: bool(),
    temp_banned_until: optionalStr(),
    max_message_chars: optionalNum(),
    attachment_max_bytes: optionalNum(),
    attachment_max_per_message: optionalNum(),
  })
  .transform(
    (summary): TicketSummary => ({
      unreadCount: summary.unread_count,
      openCount: summary.open_count,
      maxOpen: summary.max_open,
      categories: summary.categories.filter((item) => item.trim() !== ""),
      /** 管理员写的提交须知（多行纯文本） */
      notice: summary.notice,
      banned: summary.banned,
      tempBannedUntil: summary.temp_banned_until,
      ...(summary.max_message_chars !== null && summary.max_message_chars > 0
        ? { maxMessageChars: Math.floor(summary.max_message_chars) }
        : {}),
      ...(summary.attachment_max_bytes !== null &&
      summary.attachment_max_bytes > 0
        ? { attachmentMaxBytes: Math.floor(summary.attachment_max_bytes) }
        : {}),
      ...(summary.attachment_max_per_message !== null &&
      summary.attachment_max_per_message > 0
        ? {
            attachmentMaxPerMessage: Math.floor(
              summary.attachment_max_per_message,
            ),
          }
        : {}),
    }),
  );

export type TicketBanState =
  | { kind: "permanent" }
  | { kind: "temporary"; until: string }
  | null;

/** 当前是否处于工单禁用/临时禁用期（过期的临时禁用视为已恢复，与网关一致） */
export function getActiveTicketBan(
  summary: Pick<TicketSummary, "banned" | "tempBannedUntil"> | undefined,
  now: number = Date.now(),
): TicketBanState {
  if (!summary) return null;
  if (summary.banned) return { kind: "permanent" };
  if (summary.tempBannedUntil) {
    const untilMs = Date.parse(summary.tempBannedUntil);
    if (Number.isFinite(untilMs) && untilMs > now) {
      return { kind: "temporary", until: summary.tempBannedUntil };
    }
  }
  return null;
}

/** 生效的正文长度上限：优先采用网关 `max_message_chars`，缺失或非法时回退 `TICKET_BODY_MAX` */
export function effectiveTicketBodyMax(
  summary?: Pick<TicketSummary, "maxMessageChars">,
): number {
  const max = summary?.maxMessageChars;
  return typeof max === "number" && Number.isFinite(max) && max > 0
    ? Math.floor(max)
    : TICKET_BODY_MAX;
}

export interface NewTicket {
  /** 网关配了分类时必填（不分大小写对上其中一个），没配时空串 */
  category: string;
  title: string;
  body: string;
}

const inFlightCreate = new Map<string, Promise<TicketDetail>>();
const inFlightReply = new Map<string, Promise<TicketDetail>>();
/** 创建/回复工单的未决幂等键：同一内容遇到断网/超时/5xx 重试时沿用同一个 UUID，交由网关原生幂等去重 */
const unsettledCreateKey = new Map<string, string>();
const unsettledReplyKey = new Map<string, string>();
const MAX_UNSETTLED_KEYS = 50;

function rememberUnsettledKey(
  store: Map<string, string>,
  fp: string,
  key: string,
): void {
  if (!store.has(fp) && store.size >= MAX_UNSETTLED_KEYS) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  store.set(fp, key);
}

function isUnsettledTicketError(error: unknown): boolean {
  if (!isRelayError(error)) return false;
  if (error.kind === "network" || error.kind === "timeout") return true;
  if (error.reason === "IDEMPOTENCY_IN_PROGRESS") return true;
  return (
    error.kind === "server" &&
    (error.status === undefined ||
      error.status === 500 ||
      error.status === 502 ||
      error.status === 503 ||
      error.status === 504)
  );
}

function createFingerprint(input: NewTicket): string {
  return `${input.category}\0${input.title}\0${input.body}`;
}

function replyFingerprint(id: number, body: string): string {
  return `${id}\0${body}`;
}

/** 退出登录 / 切换账号 / 测试隔离用：清空工单提交的在途去重与未决幂等键 */
export function clearTicketIdempotencyState(): void {
  inFlightCreate.clear();
  inFlightReply.clear();
  unsettledCreateKey.clear();
  unsettledReplyKey.clear();
}

export const ticketsApi = {
  summary: () => relayCall("tickets.summary", SummarySchema),

  list: (
    filter: TicketFilter,
    pageNo: number,
    pageSize = TICKET_PAGE_SIZE,
  ): Promise<Page<Ticket>> =>
    relayCall("tickets.list", page(TicketSchema), {
      query: {
        ...(filter === "all" ? {} : { status: filter }),
        page: String(pageNo),
        page_size: String(pageSize),
      },
    }),

  create: (input: NewTicket): Promise<TicketDetail> => {
    const fp = createFingerprint(input);
    const existing = inFlightCreate.get(fp);
    if (existing) return existing;

    const run = (async (): Promise<TicketDetail> => {
      const idempotencyKey = unsettledCreateKey.get(fp) ?? crypto.randomUUID();
      rememberUnsettledKey(unsettledCreateKey, fp, idempotencyKey);
      try {
        const detail = await relayCall("tickets.create", TicketDetailSchema, {
          body: {
            category: input.category,
            title: input.title,
            body: input.body,
          },
          idempotencyKey,
        });
        unsettledCreateKey.delete(fp);
        return detail;
      } catch (error) {
        if (!isUnsettledTicketError(error)) {
          unsettledCreateKey.delete(fp);
        }
        throw error;
      }
    })().finally(() => {
      inFlightCreate.delete(fp);
    });

    inFlightCreate.set(fp, run);
    return run;
  },

  /** 打开一张工单（顺带把「有新回复」清掉） */
  get: (id: number) =>
    relayCall("tickets.get", TicketDetailSchema, {
      path: { id: String(id) },
    }),

  reply: (id: number, body: string): Promise<TicketDetail> => {
    const fp = replyFingerprint(id, body);
    const existing = inFlightReply.get(fp);
    if (existing) return existing;

    const run = (async (): Promise<TicketDetail> => {
      const idempotencyKey = unsettledReplyKey.get(fp) ?? crypto.randomUUID();
      rememberUnsettledKey(unsettledReplyKey, fp, idempotencyKey);
      try {
        const detail = await relayCall("tickets.reply", TicketDetailSchema, {
          path: { id: String(id) },
          body: { body },
          idempotencyKey,
        });
        unsettledReplyKey.delete(fp);
        return detail;
      } catch (error) {
        if (!isUnsettledTicketError(error)) {
          unsettledReplyKey.delete(fp);
        }
        throw error;
      }
    })().finally(() => {
      inFlightReply.delete(fp);
    });

    inFlightReply.set(fp, run);
    return run;
  },

  close: (id: number) =>
    relayCall("tickets.close", TicketDetailSchema, {
      path: { id: String(id) },
    }),

  reopen: (id: number) =>
    relayCall("tickets.reopen", TicketDetailSchema, {
      path: { id: String(id) },
    }),
};

/** 网关关了工单 */
export function isTicketsDisabled(error: unknown): boolean {
  return isRelayError(error) && error.reason === "SUPPORT_TICKET_DISABLED";
}

/** 按码位数（和网关一样，emoji 算一个） */
export function codePoints(text: string): number {
  return [...text].length;
}

/** 列表还有下一页（不靠 `pages`，网关不一定给） */
export function hasMoreTickets(last: Page<Ticket>): boolean {
  return last.page * last.pageSize < last.total;
}
