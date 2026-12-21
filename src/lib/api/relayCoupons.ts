import { z } from "zod";
import {
  bool,
  num,
  optionalStr,
  page,
  relayCall,
  str,
  type Page,
} from "./relayGateway";

/**
 * 充值优惠券（网关 `/api/v1/payment/coupons*`）：我的券、充值时试算（只读，不占券）。
 * 下单时把券的 id 作为 `coupon_id` 带上（见 relayPayment.ts），网关下单时再算一遍，
 * 和试算对不上时回 409 `COUPON_QUOTE_CHANGED`。
 */

/** 网关一页最多给 100 条：超过 100 时会悄悄只给 20 条 */
export const COUPON_PAGE_SIZE_MAX = 100;

export type CouponKind = "fixed" | "percent" | "bonus";
export type CouponStatus =
  | "available"
  | "reserved"
  | "used"
  | "expired"
  | "revoked";

const COUPON_KINDS: readonly CouponKind[] = ["fixed", "percent", "bonus"];
const COUPON_STATUSES: readonly CouponStatus[] = [
  "available",
  "reserved",
  "used",
  "expired",
  "revoked",
];

/** 认识的种类原样留下；网关以后加了新种类时按 null（界面只写名字和数值） */
const kindOf = (value: string): CouponKind | null =>
  (COUPON_KINDS as readonly string[]).includes(value)
    ? (value as CouponKind)
    : null;

const statusOf = (value: string): CouponStatus | null =>
  (COUPON_STATUSES as readonly string[]).includes(value)
    ? (value as CouponStatus)
    : null;

const TemplateSchema = z
  .object({
    name: str(),
    kind: str(),
    currency: str("CNY"),
    min_amount: num(),
    value: num(),
    max_discount: num(),
    stackable: bool(),
  })
  .transform((template) => ({
    name: template.name,
    kind: kindOf(template.kind.trim().toLowerCase()),
    currency: template.currency.trim().toUpperCase() || "CNY",
    /** 满多少（按输入的充值金额算，手续费另计） */
    minAmount: template.min_amount,
    /** 满减：金额；折扣：减免百分比（5 = 95 折）；加赠：赠送百分比 */
    value: template.value,
    /** 最多减多少（0 = 不限；加赠券不适用） */
    maxDiscount: template.max_discount,
    /** 能不能和充值阶梯优惠一起用 */
    stackable: template.stackable,
  }));

export type CouponTemplate = z.output<typeof TemplateSchema>;

const CouponSchema = z
  .object({
    id: z.number().int().positive(),
    snapshot: TemplateSchema,
    source: str(),
    status: str(),
    order_id: num(),
    order_status: str(),
    discount_amount: num(),
    bonus_amount: num(),
    expires_at: optionalStr(),
    used_at: optionalStr(),
    created_at: optionalStr(),
  })
  .transform((coupon) => ({
    id: coupon.id,
    name: coupon.snapshot.name,
    template: coupon.snapshot,
    /** 发放来源（admin、qq_checkin……） */
    source: coupon.source,
    status: statusOf(coupon.status.trim().toLowerCase()),
    /** 用在（或锁在）哪一单；0 = 没有 */
    orderId: coupon.order_id > 0 ? coupon.order_id : null,
    orderStatus: coupon.order_status || null,
    discountAmount: coupon.discount_amount,
    bonusAmount: coupon.bonus_amount,
    expiresAt: coupon.expires_at,
    usedAt: coupon.used_at,
    createdAt: coupon.created_at,
  }));

export type UserCoupon = z.output<typeof CouponSchema>;

const QuoteSchema = z
  .object({
    coupon_id: num(),
    name: str(),
    currency: str("CNY"),
    original_amount: num(),
    pay_base: num(),
    pay_amount: num(),
    credited: num(),
    bonus_amount: num(),
    discount_amount: num(),
    coupon_bonus: num(),
    fee_rate: num(),
  })
  .transform((quote) => ({
    couponId: quote.coupon_id,
    name: quote.name,
    currency: quote.currency.trim().toUpperCase() || "CNY",
    /** 输入的充值金额（支付币种） */
    originalAmount: quote.original_amount,
    /** 减免后、加手续费前 */
    payBase: quote.pay_base,
    /** 实付（含手续费） */
    payAmount: quote.pay_amount,
    /** 到账美元（含全部赠送） */
    credited: quote.credited,
    /** 全部赠送（阶梯赠送 + 券加赠，美元） */
    bonusAmount: quote.bonus_amount,
    /** 减免的钱（支付币种） */
    discountAmount: quote.discount_amount,
    /** 其中券加赠的美元 */
    couponBonus: quote.coupon_bonus,
    feeRate: quote.fee_rate,
  }));

export type CouponQuote = z.output<typeof QuoteSchema>;

interface CouponListQuery {
  page: number;
  /** 最多 100（见 COUPON_PAGE_SIZE_MAX） */
  pageSize: number;
  /** null = 全部状态（不带 status，网关把空当作全部） */
  status: CouponStatus | null;
}

/** 使用记录（核销流水）的状态：网关只认这五种，别的回 400 COUPON_INVALID */
export const COUPON_USAGE_STATUSES = [
  "reserved",
  "released",
  "used",
  "conflict",
  "honored",
] as const;
export type CouponUsageStatus = (typeof COUPON_USAGE_STATUSES)[number];

const usageStatusOf = (value: string): CouponUsageStatus | null =>
  (COUPON_USAGE_STATUSES as readonly string[]).includes(value)
    ? (value as CouponUsageStatus)
    : null;

/** 一笔用券记录：哪张券、哪一单、占用 / 退回 / 核销，省了多少（user_id、user_email 不要） */
const CouponUsageSchema = z
  .object({
    order_id: z.number().int().positive(),
    coupon_id: num(),
    name: str(),
    status: str(),
    order_status: str(),
    original_amount: num(),
    discount_amount: num(),
    bonus_amount: num(),
    currency: str("CNY"),
    created_at: optionalStr(),
    used_at: optionalStr(),
  })
  .transform((usage) => ({
    orderId: usage.order_id,
    couponId: usage.coupon_id,
    name: usage.name,
    /** 认识的状态原样留下；网关以后加了新状态时 null（界面写原文） */
    status: usageStatusOf(usage.status.trim().toLowerCase()),
    rawStatus: usage.status,
    orderStatus: usage.order_status.trim().toUpperCase() || null,
    originalAmount: usage.original_amount,
    /** 减免（支付币种） */
    discountAmount: usage.discount_amount,
    /** 券加赠（美元） */
    bonusAmount: usage.bonus_amount,
    currency: usage.currency.trim().toUpperCase() || "CNY",
    createdAt: usage.created_at,
    usedAt: usage.used_at,
  }));

export type CouponUsage = z.output<typeof CouponUsageSchema>;

interface CouponUsageQuery {
  page: number;
  pageSize: number;
  /** null = 全部状态 */
  status: CouponUsageStatus | null;
  /** 券 ID 或订单 ID（全等匹配）；空串 = 不搜 */
  search: string;
}

interface CouponQuoteInput {
  amount: number;
  paymentType: string;
  paymentSubtype?: string;
}

const clampPageSize = (size: number) =>
  Math.min(COUPON_PAGE_SIZE_MAX, Math.max(1, Math.floor(size)));

export const couponsApi = {
  /** 我的券（按状态分页） */
  mine: (query: CouponListQuery): Promise<Page<UserCoupon>> =>
    relayCall("payment.coupons", page(CouponSchema), {
      query: {
        page: String(Math.max(1, Math.floor(query.page))),
        page_size: String(clampPageSize(query.pageSize)),
        ...(query.status ? { status: query.status } : {}),
      },
    }),

  /** 用券记录：占用、取消退回、付款核销（按订单倒序） */
  usage: (query: CouponUsageQuery): Promise<Page<CouponUsage>> => {
    const search = query.search.trim().slice(0, 200);
    return relayCall("payment.couponUsage", page(CouponUsageSchema), {
      query: {
        page: String(Math.max(1, Math.floor(query.page))),
        page_size: String(clampPageSize(query.pageSize)),
        ...(query.status ? { status: query.status } : {}),
        ...(search ? { search } : {}),
      },
    });
  },

  /** 用这张券充这么多钱，实付和到账各是多少（只读，不占券） */
  quote: (couponId: number, input: CouponQuoteInput): Promise<CouponQuote> =>
    relayCall("payment.couponQuote", QuoteSchema, {
      path: { id: String(couponId) },
      body: {
        amount: input.amount,
        payment_type: input.paymentType,
        ...(input.paymentSubtype?.trim()
          ? { payment_subtype: input.paymentSubtype.trim() }
          : {}),
      },
    }),
};
