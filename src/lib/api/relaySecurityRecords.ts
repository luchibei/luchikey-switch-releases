import { z } from "zod";
import {
  list,
  num,
  optionalNum,
  optionalStr,
  page,
  relayCall,
  str,
  bool,
  type Page,
} from "./relayGateway";

/**
 * LuchiKey 版（第 4 批）：安全记录（网关的提示词审核处罚）。
 *
 * 网关会审核发给模型的请求；明确拦下的风险请求累计到一定次数，按站点的策略拒绝这个会话（或这个
 * 用户全部的模型请求），或者先转到受限分组。这里看：现在有没有受限制、因为什么、到什么时候解除，
 * 以及每一次命中的记录（可以展开看触发审核的那条提示词原文，只有本人和管理员看得到）。
 * 只限制模型 API 请求，不影响登录和看资料。
 */

const StateSchema = z
  .object({
    /** `session`（某个会话）、`user`（全部请求）、`request`（只有那一次） */
    scope: str(),
    subject_key: str(),
    count: num(),
    blocked_until: optionalStr(),
    route_until: optionalStr(),
    /** `block` 拒绝请求、`route` 转受限分组、`record` 还没到阈值、`observe` 只观察、`none` 没限制 */
    action: str(),
    reason: str(),
    updated_at: optionalStr(),
  })
  .transform((state) => ({
    scope: state.scope,
    /** 会话的标识（只显示前 12 位） */
    subjectKey: state.subject_key,
    count: state.count,
    /** 解除时间（只按当前有效处罚 action 给出；`record`/`observe`/`none` 不带过期或无效时间） */
    until:
      state.action === "block"
        ? state.blocked_until
        : state.action === "route"
          ? state.route_until
          : null,
    action: state.action,
    reason: state.reason,
    updatedAt: state.updated_at,
  }));

export type SecurityState = z.output<typeof StateSchema>;

const SummarySchema = z
  .object({
    enabled: bool(),
    observe_only: bool(),
    policy: str(),
    threshold: num(),
    restricted: bool(),
    states: list(StateSchema),
  })
  .transform((summary) => ({
    /** 站点开了请求处罚 */
    enabled: summary.enabled,
    /** 只观察：只记命中，不新增处罚 */
    observeOnly: summary.observe_only,
    policy: summary.policy,
    /** 累计多少次触发处罚 */
    threshold: summary.threshold,
    /** 现在模型请求受限制 */
    restricted: summary.restricted,
    states: summary.states,
  }));

export type SecuritySummary = z.output<typeof SummarySchema>;

const EventSchema = z
  .object({
    id: num(),
    scope: str(),
    reason: str(),
    model: str(),
    count: num(),
    api_key_id: optionalNum(),
    created_at: optionalStr(),
    full_prompt: optionalStr(),
  })
  .transform((event) => ({
    id: event.id,
    scope: event.scope,
    /** 原因 / 命中的分类 */
    reason: event.reason,
    model: event.model,
    /** 这一轮累计的第几次 */
    count: event.count,
    apiKeyId: event.api_key_id,
    createdAt: event.created_at,
    /** 触发审核的提示词原文（只有单条详情里有） */
    fullPrompt: event.full_prompt,
  }));

export type SecurityEvent = z.output<typeof EventSchema>;

/** 记录每页几条（网关上限 100；网页上一页 10 条） */
export const SECURITY_EVENTS_PAGE_SIZE = 10;

export const securityRecordsApi = {
  summary: (): Promise<SecuritySummary> =>
    relayCall("security.summary", SummarySchema),

  events: (pageNumber: number): Promise<Page<SecurityEvent>> =>
    relayCall("security.events", page(EventSchema), {
      query: {
        page: String(pageNumber),
        page_size: String(SECURITY_EVENTS_PAGE_SIZE),
      },
    }),

  /** 单条记录，带触发审核的提示词原文 */
  event: (id: number): Promise<SecurityEvent> =>
    relayCall("security.event", EventSchema, { path: { id: String(id) } }),
};
