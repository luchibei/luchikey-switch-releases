import type { RelayError, RelayErrorKind } from "@/lib/api/relayAccount";
import type { Page } from "@/lib/api/relayGateway";
import type {
  Ticket,
  TicketDetail,
  TicketMessage,
  TicketSummary,
} from "@/lib/api/relayTickets";

/** 工单测试共用的数据（已经是 zod 转换后的样子） */

export const SIGNED_IN = {
  signedIn: true,
  remembered: true,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
  user: { id: 1, email: "user@example.com", username: "" },
};

export const ticket = (id: number, extra: Partial<Ticket> = {}): Ticket => ({
  id,
  category: "API 使用问题",
  title: `工单标题 ${id}`,
  status: "pending",
  messageCount: 1,
  lastMessageAt: "2026-11-24T10:00:00Z",
  lastFromStaff: false,
  unread: false,
  createdAt: "2026-11-24T09:00:00Z",
  closedAt: null,
  closedBy: null,
  ...extra,
});

export const message = (
  id: number,
  body: string,
  fromStaff = false,
): TicketMessage => ({
  id,
  fromStaff,
  body,
  createdAt: `2026-11-24T10:${String(id).padStart(2, "0")}:00Z`,
});

export const detail = (
  base: Ticket,
  messages: TicketMessage[],
): TicketDetail => ({ ticket: base, messages });

export const page = (
  items: Ticket[],
  total = items.length,
  pageNo = 1,
): Page<Ticket> => ({
  items,
  total,
  page: pageNo,
  pageSize: 20,
  pages: Math.max(1, Math.ceil(total / 20)),
});

export const summary = (extra: Partial<TicketSummary> = {}): TicketSummary => ({
  unreadCount: 0,
  openCount: 1,
  maxOpen: 5,
  categories: ["账户与充值", "API 使用问题"],
  notice: "",
  ...extra,
});

export const relayError = (
  reason: string,
  kind: RelayErrorKind = "conflict",
  status = 409,
): RelayError => ({ kind, reason, status, message: reason });
