import { z } from "zod";
import {
  bool,
  list,
  num,
  optionalNum,
  optionalStr,
  relayCall,
  str,
  type Page,
} from "./relayGateway";

/**
 * 账单明细与信用额自动抵扣（网关 `GET /api/v1/user/balance-events` 与 `GET /api/v1/user/auto-credit`）。
 */

export const BalanceEventSchema = z
  .object({
    id: num(),
    type: str(),
    amount: optionalNum(),
    value: optionalNum(),
    status: str(),
    code: optionalStr(),
    notes: optionalStr(),
    group_id: optionalNum(),
    group_name: optionalStr(),
    created_at: str(),
    used_at: optionalStr(),
  })
  .transform((ev) => ({
    id: ev.id,
    type: ev.type,
    /** 优先取 amount，缺失时回退 value */
    amount: ev.amount ?? ev.value ?? 0,
    value: ev.value ?? ev.amount ?? 0,
    status: ev.status,
    code: ev.code,
    notes: ev.notes,
    groupId: ev.group_id,
    groupName: ev.group_name,
    createdAt: ev.created_at,
    usedAt: ev.used_at,
  }));

export type BalanceEvent = z.output<typeof BalanceEventSchema>;

const BalanceEventsPageSchema = z
  .object({
    items: list(BalanceEventSchema),
    total: num(),
    page: num(1),
    page_size: num(20),
    pages: num(),
    total_recharged: optionalNum(),
  })
  .transform((res): BalanceEventsPage => {
    const pageSize = res.page_size > 0 ? res.page_size : 20;
    const pages = res.pages > 0 ? res.pages : Math.ceil(res.total / pageSize);
    return {
      items: res.items,
      total: res.total,
      page: res.page,
      pageSize,
      pages,
      totalRecharged: res.total_recharged ?? 0,
    };
  });

export interface BalanceEventsPage extends Page<BalanceEvent> {
  totalRecharged: number;
}

export interface FetchBalanceEventsInput {
  page?: number;
  pageSize?: number;
  type?: string;
}

export function fetchBalanceEvents(
  input: FetchBalanceEventsInput = {},
): Promise<BalanceEventsPage> {
  return relayCall("user.balanceEvents", BalanceEventsPageSchema, {
    query: {
      ...(input.page ? { page: String(input.page) } : {}),
      ...(input.pageSize ? { page_size: String(input.pageSize) } : {}),
      ...(input.type ? { type: input.type } : {}),
    },
  });
}

export const AutoCreditEntrySchema = z
  .object({
    id: num(),
    amount: num(),
    status: str("pending"),
    created_at: str(),
    settled_at: optionalStr(),
  })
  .transform((entry) => ({
    id: entry.id,
    amount: entry.amount,
    status: (entry.status === "settled" ? "settled" : "pending") as
      | "pending"
      | "settled",
    createdAt: entry.created_at,
    settledAt: entry.settled_at,
  }));

export type AutoCreditEntry = z.output<typeof AutoCreditEntrySchema>;

const AutoCreditSchema = z
  .object({
    enabled: bool(),
    outstanding: num(),
    entries: list(AutoCreditEntrySchema),
    has_more: bool(),
    next_before_id: optionalNum(),
  })
  .transform((res) => ({
    enabled: res.enabled,
    outstanding: res.outstanding,
    entries: res.entries,
    hasMore: res.has_more,
    nextBeforeId: res.next_before_id,
  }));

export type AutoCreditHistory = z.output<typeof AutoCreditSchema>;

export function fetchAutoCredit(
  input: { beforeId?: number | null } = {},
): Promise<AutoCreditHistory> {
  return relayCall("user.autoCredit", AutoCreditSchema, {
    query: {
      ...(input.beforeId && input.beforeId > 0
        ? { before_id: String(input.beforeId) }
        : {}),
    },
  });
}
