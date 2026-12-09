import { z } from "zod";
import { isRelayError } from "./relayAccount";
import {
  bool,
  list,
  num,
  optionalStr,
  page,
  relayCall,
  str,
  type Page,
} from "./relayGateway";

/**
 * 工单（网关 `/support-tickets`）。网关关了工单时每个接口都回 403 `SUPPORT_TICKET_DISABLED`；
 * 公开设置里的 `support_ticket_enabled` 决定显不显示入口。没有附件（截图先传图床再贴链接），
 * 消息是纯文本，只有 http(s) 链接可以点。限制：标题 100 字、正文 5000 字（按码位数）、
 * 每人未关闭的最多 `max_open` 张、24 小时最多 10 张、每分钟最多 5 条消息、每张最多 200 条。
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

const MessageSchema = z
  .object({
    id: num(),
    author_role: str("user"),
    body: str(),
    created_at: str(),
  })
  .transform((message) => ({
    id: message.id,
    /** 客服说的（网关不给客服的名字） */
    fromStaff: message.author_role === "admin",
    body: message.body,
    createdAt: message.created_at,
  }));

export type TicketMessage = z.output<typeof MessageSchema>;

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

const SummarySchema = z
  .object({
    unread_count: num(),
    open_count: num(),
    max_open: num(5),
    categories: list(z.string()),
    notice: str(),
  })
  .transform((summary) => ({
    unreadCount: summary.unread_count,
    openCount: summary.open_count,
    maxOpen: summary.max_open,
    categories: summary.categories.filter((item) => item.trim() !== ""),
    /** 管理员写的提交须知（多行纯文本） */
    notice: summary.notice,
  }));

export type TicketSummary = z.output<typeof SummarySchema>;

export interface NewTicket {
  /** 网关配了分类时必填（不分大小写对上其中一个），没配时空串 */
  category: string;
  title: string;
  body: string;
}

const inFlightCreate = new Map<string, Promise<TicketDetail>>();
const inFlightReply = new Map<string, Promise<TicketDetail>>();
const unsettledCreateAt = new Map<string, number>();
const unsettledReplyAt = new Map<string, number>();
const RECONCILE_WINDOW_MS = 15_000;

function isUnsettledTicketError(error: unknown): boolean {
  if (!isRelayError(error)) return false;
  if (error.kind === "network" || error.kind === "timeout") return true;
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

async function findExistingCreatedTicket(
  input: NewTicket,
  startedAt: number,
): Promise<TicketDetail | null> {
  try {
    const recent = await ticketsApi.list("all", 1, TICKET_PAGE_SIZE);
    const candidates = recent.items.filter((item) => {
      if (item.title !== input.title || item.category !== input.category) {
        return false;
      }
      const createdMs = Date.parse(item.createdAt);
      return !Number.isFinite(createdMs) || createdMs >= startedAt - RECONCILE_WINDOW_MS;
    });
    for (const candidate of candidates) {
      const detail = await ticketsApi.get(candidate.id);
      if (
        detail.messages.some(
          (message) => !message.fromStaff && message.body === input.body,
        )
      ) {
        return detail;
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function findExistingReply(
  id: number,
  body: string,
  startedAt: number,
): Promise<TicketDetail | null> {
  try {
    const detail = await ticketsApi.get(id);
    const matched = detail.messages.some((message) => {
      if (message.fromStaff || message.body !== body) return false;
      const createdMs = Date.parse(message.createdAt);
      return !Number.isFinite(createdMs) || createdMs >= startedAt - RECONCILE_WINDOW_MS;
    });
    return matched ? detail : null;
  } catch {
    return null;
  }
}

/** 测试隔离用：清空工单提交的在途去重与未决重试状态 */
export function clearTicketIdempotencyState(): void {
  inFlightCreate.clear();
  inFlightReply.clear();
  unsettledCreateAt.clear();
  unsettledReplyAt.clear();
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
      const priorAt = unsettledCreateAt.get(fp);
      const startedAt = priorAt ?? Date.now();
      if (priorAt !== undefined) {
        const recovered = await findExistingCreatedTicket(input, priorAt);
        if (recovered) {
          unsettledCreateAt.delete(fp);
          return recovered;
        }
      }
      try {
        const detail = await relayCall("tickets.create", TicketDetailSchema, {
          body: {
            category: input.category,
            title: input.title,
            body: input.body,
          },
        });
        unsettledCreateAt.delete(fp);
        return detail;
      } catch (error) {
        if (isUnsettledTicketError(error)) {
          unsettledCreateAt.set(fp, startedAt);
        } else {
          unsettledCreateAt.delete(fp);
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
      const priorAt = unsettledReplyAt.get(fp);
      const startedAt = priorAt ?? Date.now();
      if (priorAt !== undefined) {
        const recovered = await findExistingReply(id, body, priorAt);
        if (recovered) {
          unsettledReplyAt.delete(fp);
          return recovered;
        }
      }
      try {
        const detail = await relayCall("tickets.reply", TicketDetailSchema, {
          path: { id: String(id) },
          body: { body },
        });
        unsettledReplyAt.delete(fp);
        return detail;
      } catch (error) {
        if (isUnsettledTicketError(error)) {
          unsettledReplyAt.set(fp, startedAt);
        } else {
          unsettledReplyAt.delete(fp);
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
