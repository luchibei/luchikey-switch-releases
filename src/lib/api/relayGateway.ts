import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import type { RelayError } from "./relayAccount";

/**
 * LuchiKey 版：网页控制台里其余的用户操作（签到、充值、订单、改 Key……）在软件里原生做。
 *
 * 后端只认白名单里的接口名（`src-tauri/src/relay_account/endpoints.rs`），路径参数、查询参数、
 * 请求体都在 Rust 里检查，令牌不出 Rust。网关回的 `data` 原样传到这里，按各接口的格式校验
 * （zod）：字段名从网关的 snake_case 换成 camelCase，缺的给默认值；格式对不上时按
 * 「网关回了看不懂的东西」（`unexpectedResponse`）报错，界面提示更新应用。
 */
export type RelayEndpoint =
  | "account.me"
  | "settings.public"
  | "checkin.status"
  | "checkin.do"
  | "payment.checkoutInfo"
  | "payment.config"
  | "payment.createOrder"
  | "payment.order"
  | "payment.verify"
  | "payment.cancel"
  | "payment.verifyTransaction"
  | "payment.crypto"
  | "payment.myOrders"
  | "payment.refundProviders"
  | "payment.requestRefund"
  | "keys.get"
  | "keys.update"
  | "keys.dailyUsage"
  | "usage.list"
  | "usage.stats"
  | "usage.snapshot"
  | "usage.errors"
  | "usage.errorDetail"
  | "announcements.list"
  | "announcements.read"
  | "tickets.summary"
  | "tickets.list"
  | "tickets.create"
  | "tickets.get"
  | "tickets.reply"
  | "tickets.close"
  | "tickets.reopen"
  | "keyRisk.list"
  | "keyRisk.acknowledge"
  | "affiliate.detail"
  | "affiliate.transfer"
  | "redeem.history"
  // 第 4 批：账号与安全
  | "profile.get"
  | "profile.update"
  | "notifyEmail.sendCode"
  | "notifyEmail.verify"
  | "notifyEmail.toggle"
  | "notifyEmail.remove"
  | "totp.status"
  | "totp.method"
  | "totp.sendCode"
  | "totp.setup"
  | "totp.enable"
  | "totp.disable"
  | "totp.regenerate"
  | "passkeys.list"
  | "passkeys.rename"
  | "emailBinding.sendCode"
  // 登录页上的（不用登录）
  | "auth.sendVerifyCode"
  | "auth.forgotPassword"
  | "auth.validateInvitation"
  | "auth.validatePromo"
  // 安全记录、QQ 群账号绑定
  | "security.summary"
  | "security.events"
  | "security.event"
  | "qqbot.binding"
  | "qqbot.createCode"
  | "qqbot.confirm"
  // 第 5 批：价格、状态、订阅、MCP、平台额度、Key 并发
  | "pricing.list"
  | "pricing.plaza"
  | "groups.rates"
  | "groups.models"
  | "channels.available"
  | "usage.timing"
  | "usage.dashboardModels"
  | "monitor.v2Matrix"
  | "monitor.v2Snapshot"
  | "monitor.v3Status"
  | "monitor.v3Incidents"
  | "monitor.v1List"
  | "monitor.v1Detail"
  | "monitor.v1DegradationChecks"
  | "account.unbindIdentity"
  | "account.startIdentityBinding"
  | "pelican.list"
  | "subscriptions.list"
  | "mcp.config"
  | "mcp.grants"
  | "mcp.revokeGrant"
  | "user.platformQuotas"
  | "keys.concurrency"
  // 第 6 批（和网页控制台对齐）：抽奖、充值优惠券、通道监控 V2 分表、鹈鹕作品原文、流量统计
  | "lottery.pools"
  | "lottery.draw"
  | "lottery.records"
  | "lottery.invite"
  | "lottery.claimInvitation"
  | "payment.coupons"
  | "payment.couponQuote"
  | "payment.couponUsage"
  | "monitor.v2Dimensions"
  | "monitor.v2Models"
  | "monitor.v2Errors"
  | "monitor.v2Users"
  | "pelican.item"
  | "usage.traffic"
  | "usage.trafficKeys"
  // 第 7 批：自助开票、商店订单代理、账单明细、自动抵扣、模型广场性能、地区首选域名
  | "invoices.summary"
  | "invoices.list"
  | "invoices.orders"
  | "invoices.get"
  | "invoices.create"
  | "invoices.updateHeader"
  | "invoices.payFee"
  | "invoices.cancel"
  | "invoices.profiles.list"
  | "invoices.profiles.create"
  | "invoices.profiles.update"
  | "invoices.profiles.delete"
  | "shopBridge.orders"
  | "shopBridge.claimGuestOrder"
  | "user.balanceEvents"
  | "user.autoCredit"
  | "pricing.performance"
  | "network.preferredEndpoint"
  // 第 8 批（v2.30.5 补齐）：代理商分销与币安 UID 回执核验
  | "affiliate.agentGroups"
  | "affiliate.agentUpdateRate"
  | "affiliate.agentSettlements"
  | "affiliate.agentTotals"
  | "payment.binanceClaim";

export interface RelayCallArgs {
  /** 路径参数：`id`（正整数）、`trade`（订单号）、`grant`（43 位 MCP 授权 ID） */
  path?: Record<string, string>;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
  /**
   * 幂等键（UUID，`crypto.randomUUID()`）：同一次操作重试时给同一个，网关不会做两遍。
   * 只有标了收的接口能带：`payment.createOrder` 可带可不带，`lottery.draw` 必须带；
   * 别的接口带了、该带的没带、写法不是 UUID，都在本机拒绝（`kind: "invalidRequest"`，
   * `reason` 是 `IDEMPOTENCY_KEY_NOT_ALLOWED` / `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_INVALID`）。
   */
  idempotencyKey?: string;
}

function unexpected(endpoint: RelayEndpoint, issue: string): RelayError {
  return {
    kind: "unexpectedResponse",
    message: `${endpoint}: ${issue}`,
  };
}

/** 调用白名单里的一个接口，回应按 `schema` 校验后返回 */
export async function relayCall<T>(
  endpoint: RelayEndpoint,
  schema: z.ZodType<T>,
  args?: RelayCallArgs,
): Promise<T> {
  const data = await invoke<unknown>("relay_call", {
    endpoint,
    args: args ?? null,
  });
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw unexpected(
      endpoint,
      issue ? `${issue.path.join(".")} ${issue.message}` : "invalid data",
    );
  }
  return parsed.data;
}

// ── 校验用的小工具：网关的字段时有时无、偶尔是 null，金额偶尔是字符串 ──────────

const NUMERIC_TEXT = /^-?\d+(\.\d+)?$/;

/** 数（也认数字字符串）；没有或是 null 时给 `fallback` */
export const num = (fallback = 0) =>
  z
    .union([z.number(), z.string().regex(NUMERIC_TEXT).transform(Number)])
    .nullish()
    .transform((value) =>
      value === null || value === undefined || !Number.isFinite(value)
        ? fallback
        : value,
    );

/** 可以没有的数：没有时是 null */
export const optionalNum = () =>
  z
    .union([z.number(), z.string().regex(NUMERIC_TEXT).transform(Number)])
    .nullish()
    .transform((value) =>
      value === null || value === undefined || !Number.isFinite(value)
        ? null
        : value,
    );

/** 字符串；没有或是 null 时给 `fallback` */
export const str = (fallback = "") =>
  z
    .string()
    .nullish()
    .transform((value) => value ?? fallback);

/** 可以没有的字符串：没有或是空串时是 null */
export const optionalStr = () =>
  z
    .string()
    .nullish()
    .transform((value) => (value ? value : null));

export const bool = (fallback = false) =>
  z
    .boolean()
    .nullish()
    .transform((value) => value ?? fallback);

/** 列表；没有或是 null 时是空列表 */
export const list = <T>(item: z.ZodType<T>) =>
  z
    .array(item)
    .nullish()
    .transform((value) => value ?? []);

/** 分页列表（`{items, total, page, page_size, pages}`） */
export const page = <T>(item: z.ZodType<T>) =>
  z
    .object({
      items: list(item),
      total: num(),
      page: num(1),
      page_size: num(20),
      pages: num(),
    })
    .transform((value) => ({
      items: value.items,
      total: value.total,
      page: value.page,
      pageSize: value.page_size,
      pages: value.pages,
    }));

export type Page<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
};
