import { z } from "zod";
import { EDITION } from "@/config/edition";
import type {
  BonusMode,
  BonusTier,
  PayMethodLimits,
} from "@/lib/luchikey/payment";
import { parseHelpImage, type HelpImage } from "@/lib/luchikey/helpImage";
import { recordServerTime } from "@/lib/luchikey/paymentClock";
import { safePaymentUrl } from "@/lib/luchikey/safeUrl";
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
 * 充值和订单（网关 `/api/v1/payment/*`）。一次下单接口管余额充值和订阅；支付结果靠渠道回调，
 * 应用只轮询订单状态。下单的回应里有付款二维码 / 收款地址 / 付款页，之后查订单不会再给，
 * 所以由应用记在本机（`paymentStore.ts`），「继续支付」靠它。
 */

/** 网关只认同一主机的 `/payment/result`；带上它网关才发 resume_token（和网页控制台一致） */
export const PAYMENT_RETURN_URL = `${new URL(EDITION.relayBaseUrl).origin}/payment/result`;

/** 基于当前网关地址动态推导同源 `/payment/result` 回调地址，默认回退至 `.com`。 */
export function getPaymentReturnUrl(relayBaseOrHost?: string | null): string {
  const raw = relayBaseOrHost?.trim();
  if (!raw) return PAYMENT_RETURN_URL;
  const candidate = raw.includes("://") ? raw : `https://${raw}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return `${parsed.origin}/payment/result`;
    }
  } catch {
    return PAYMENT_RETURN_URL;
  }
  return PAYMENT_RETURN_URL;
}

const MethodFeeRatesSchema = z
  .object({
    fee_rate: num(),
    fee_rate_min: optionalNum(),
    fee_rate_max: optionalNum(),
  })
  .transform((r) => ({
    feeRate: r.fee_rate,
    feeRateMin: r.fee_rate_min,
    feeRateMax: r.fee_rate_max,
  }));

export type MethodFeeRates = z.output<typeof MethodFeeRatesSchema>;

const MethodSchema = z
  .object({
    payment_type: str(),
    display_name: str(),
    currency: str("CNY"),
    fee_rate: num(),
    fee_rate_min: optionalNum(),
    fee_rate_max: optionalNum(),
    sub_methods: z.record(z.string(), MethodFeeRatesSchema).nullish(),
    single_min: num(),
    single_max: num(),
    /** 当天额度用完、没有可用渠道时 false（字段没有时当可用） */
    available: bool(true),
  })
  .transform(
    (method): PayMethod => ({
      displayName: method.display_name,
      available: method.available,
      currency: method.currency,
      feeRate: method.fee_rate,
      feeRateMin: method.fee_rate_min,
      feeRateMax: method.fee_rate_max,
      ...(method.sub_methods ? { subMethods: method.sub_methods } : {}),
      singleMin: method.single_min,
      singleMax: method.single_max,
    }),
  );

export interface PayMethod extends PayMethodLimits {
  displayName: string;
  available: boolean;
  subMethods?: Record<string, MethodFeeRates>;
}

const TierSchema = z
  .object({ min_amount: num(), bonus_percent: num() })
  .transform(
    (tier): BonusTier => ({
      minAmount: tier.min_amount,
      percent: tier.bonus_percent,
    }),
  );

const PlanSchema = z
  .object({
    id: z.number().int().positive(),
    group_id: num(),
    group_platform: str(),
    group_name: str(),
    rate_multiplier: num(1),
    peak_rate_enabled: bool(),
    peak_start: str(),
    peak_end: str(),
    peak_rate_multiplier: num(1),
    daily_limit_usd: optionalNum(),
    weekly_limit_usd: optionalNum(),
    monthly_limit_usd: optionalNum(),
    supported_model_scopes: list(z.string()),
    name: str(),
    description: str(),
    product_name: str(),
    price: num(),
    original_price: optionalNum(),
    currency: str(),
    validity_days: num(30),
    validity_unit: str("day"),
    features: list(z.string()),
  })
  .transform((p) => {
    const unit = p.validity_unit.trim().toLowerCase();
    const effectiveDays =
      unit === "week" || unit === "weeks"
        ? p.validity_days * 7
        : unit === "month" || unit === "months"
          ? p.validity_days * 30
          : p.validity_days;
    return {
      id: p.id,
      groupId: p.group_id,
      groupPlatform: p.group_platform,
      groupName: p.group_name,
      rateMultiplier: p.rate_multiplier,
      peakRateEnabled: p.peak_rate_enabled,
      peakStart: p.peak_start,
      peakEnd: p.peak_end,
      peakRateMultiplier: p.peak_rate_multiplier,
      dailyLimitUsd: p.daily_limit_usd,
      weeklyLimitUsd: p.weekly_limit_usd,
      monthlyLimitUsd: p.monthly_limit_usd,
      supportedModelScopes: p.supported_model_scopes,
      name: p.name,
      description: p.description,
      productName: p.product_name,
      price: p.price,
      originalPrice: p.original_price,
      currency: p.currency,
      validityDays: p.validity_days,
      validityUnit: p.validity_unit,
      effectiveDays,
      features: p.features,
    };
  });

export type SubscriptionPlan = z.output<typeof PlanSchema>;

const CheckoutSchema = z
  .object({
    methods: z.record(z.string(), MethodSchema).nullish(),
    global_min: num(),
    global_max: num(),
    balance_disabled: bool(),
    balance_recharge_multiplier: num(1),
    recharge_fee_rate: num(),
    recharge_fee_waiver_min: num(0),
    usdt_recharge_fee_waiver_min: num(0),
    recharge_bonus_tiers: list(TierSchema),
    recharge_bonus_notice: optionalStr(),
    recharge_bonus_mode: optionalStr(),
    campaign_bonus_active: bool(),
    campaign_bonus_rate: num(),
    help_text: optionalStr(),
    help_image_url: optionalStr(),
    plans: list(PlanSchema),
    subscription_usd_to_cny_rate: num(0),
  })
  .transform((info) => ({
    /** 付款方式名 → 限制和费率 */
    methods: info.methods ?? {},
    globalMin: info.global_min,
    globalMax: info.global_max,
    /** 管理员关了余额充值（只能买订阅） */
    balanceDisabled: info.balance_disabled,
    /** 每 1 元（支付币种）到账多少美元 */
    multiplier: info.balance_recharge_multiplier,
    globalFeeRate: info.recharge_fee_rate,
    rechargeFeeWaiverMin: Math.max(0, info.recharge_fee_waiver_min),
    usdtRechargeFeeWaiverMin: Math.max(0, info.usdt_recharge_fee_waiver_min),
    bonusTiers: info.recharge_bonus_tiers,
    bonusMode: (info.recharge_bonus_mode?.trim()
      ? info.recharge_bonus_mode.trim().toLowerCase() === "discount"
        ? "discount"
        : "bonus"
      : null) as BonusMode | null,
    bonusNotice: info.campaign_bonus_active ? info.recharge_bonus_notice : null,
    /** 充值返现活动（网关确认这个账号有资格）：按比例统一赠送，没给比例时 10%（和网页控制台一样） */
    campaign: info.campaign_bonus_active
      ? {
          rate: info.campaign_bonus_rate > 0 ? info.campaign_bonus_rate : 0.1,
        }
      : null,
    helpText: info.help_text,
    helpImage: parseHelpImage(info.help_image_url),
    plans: info.plans,
    subscriptionUsdToCnyRate: Math.max(0, info.subscription_usd_to_cny_rate),
  }));

export type CheckoutInfo = Omit<
  z.output<typeof CheckoutSchema>,
  | "bonusMode"
  | "helpImage"
  | "rechargeFeeWaiverMin"
  | "usdtRechargeFeeWaiverMin"
> & {
  bonusMode?: BonusMode | null;
  helpImage?: HelpImage | null;
  rechargeFeeWaiverMin?: number;
  usdtRechargeFeeWaiverMin?: number;
};

/** `checkout-info` 没给优惠模式时，从 `config` 取兜底 */
const ConfigSchema = z
  .object({
    recharge_bonus_mode: optionalStr(),
    order_timeout_minutes: num(30),
    max_pending_orders: num(3),
  })
  .transform((config) => ({
    bonusMode: (config.recharge_bonus_mode?.trim().toLowerCase() === "discount"
      ? "discount"
      : "bonus") as BonusMode,
    orderTimeoutMinutes: config.order_timeout_minutes,
    maxPendingOrders: config.max_pending_orders,
  }));

export type PaymentConfig = z.output<typeof ConfigSchema>;

export type PaymentOrderType = "balance" | "subscription" | "invoice_fee";

export function normalizePaymentOrderType(
  raw: string | null | undefined,
): PaymentOrderType {
  const value = raw?.trim().toLowerCase();
  if (value === "subscription") return "subscription";
  if (value === "invoice_fee") return "invoice_fee";
  return "balance";
}

const BinancePayDetailsSchema = z
  .object({
    reference: str(),
    receiver_id: str(),
    exact_amount: str(),
    receive_link: optionalStr(),
  })
  .transform((d) => ({
    reference: d.reference,
    receiverId: d.receiver_id,
    exactAmount: d.exact_amount,
    receiveLink: d.receive_link,
  }));

export type BinancePayDetails = z.output<typeof BinancePayDetailsSchema>;

const OkxPayDetailsSchema = z
  .object({
    reference: str(),
    receiver_id: str(),
    exact_amount: str(),
  })
  .transform((d) => ({
    reference: d.reference,
    receiverId: d.receiver_id,
    exactAmount: d.exact_amount,
  }));

export type OkxPayDetails = z.output<typeof OkxPayDetailsSchema>;

function createCreatedSchema(consoleOrigin?: string | null) {
  return z
    .object({
      order_id: num(),
      out_trade_no: str(),
      amount: num(),
      pay_amount: num(),
      fee_rate: num(),
      bonus_amount: num(),
      status: str("PENDING"),
      payment_type: str(),
      payment_subtype: optionalStr(),
      order_type: optionalStr(),
      invoice_id: optionalNum(),
      invoice_no: optionalStr(),
      currency: optionalStr(),
      pay_url: optionalStr(),
      qr_code: optionalStr(),
      client_secret: optionalStr(),
      expires_at: optionalStr(),
      payment_mode: optionalStr(),
      crypto_amount: optionalStr(),
      crypto_address: optionalStr(),
      crypto_network: optionalStr(),
      crypto_token: optionalStr(),
      binance_pay: BinancePayDetailsSchema.nullish().transform(
        (v) => v ?? null,
      ),
      okx_pay: OkxPayDetailsSchema.nullish().transform((v) => v ?? null),
      server_time: optionalStr(),
    })
    .transform((order) => {
      if (order.server_time) recordServerTime(order.server_time);
      return {
        orderId: order.order_id,
        outTradeNo: order.out_trade_no,
        /** 到账的美元（含赠送） */
        amount: order.amount,
        /** 要付的钱（支付币种，含手续费） */
        payAmount: order.pay_amount,
        feeRate: order.fee_rate,
        bonusAmount: order.bonus_amount,
        status: order.status,
        paymentType: order.payment_type,
        paymentSubtype: order.payment_subtype,
        orderType: normalizePaymentOrderType(order.order_type),
        invoiceId: order.invoice_id,
        invoiceNo: order.invoice_no,
        currency: order.currency,
        /** 只认 https（站内相对路径按当前控制台补全）；不合规时当没有付款页 */
        payUrl: safePaymentUrl(order.pay_url, consoleOrigin),
        qrCode: order.qr_code,
        /** 银行卡（Stripe、Airwallex）才有：要在网页里填卡 */
        hasCardSecret: Boolean(order.client_secret),
        expiresAt: order.expires_at,
        paymentMode: order.payment_mode,
        cryptoAmount: order.crypto_amount,
        cryptoAddress: order.crypto_address,
        cryptoNetwork: order.crypto_network,
        cryptoToken: order.crypto_token,
        binancePay: order.binance_pay,
        okxPay: order.okx_pay,
        serverTime: order.server_time,
      };
    });
}

const CreatedSchema = createCreatedSchema();

type ParsedCreatedOrder = z.output<typeof CreatedSchema>;
export type CreatedOrder = Omit<
  ParsedCreatedOrder,
  | "invoiceId"
  | "invoiceNo"
  | "paymentSubtype"
  | "binancePay"
  | "okxPay"
  | "serverTime"
> & {
  invoiceId?: number | null;
  invoiceNo?: string | null;
  paymentSubtype?: string | null;
  binancePay?: BinancePayDetails | null;
  okxPay?: OkxPayDetails | null;
  serverTime?: string | null;
};

/** 订单用了的券（网关 `coupon`）：券名、减免、加赠；付了款但券冲突时要人工核对 */
const OrderCouponSchema = z
  .object({
    id: num(),
    name: str(),
    discount_amount: num(),
    bonus_amount: num(),
    review_required: bool(),
  })
  .transform((coupon) => ({
    id: coupon.id,
    name: coupon.name,
    discountAmount: coupon.discount_amount,
    bonusAmount: coupon.bonus_amount,
    reviewRequired: coupon.review_required,
  }));

function createOrderSchema(consoleOrigin?: string | null) {
  return z
    .object({
      id: num(),
      out_trade_no: str(),
      amount: num(),
      pay_amount: num(),
      fee_rate: num(),
      bonus_amount: num(),
      currency: optionalStr(),
      amount_currency: optionalStr(),
      payment_type: str(),
      payment_subtype: optionalStr(),
      order_type: str("balance"),
      invoice_id: optionalNum(),
      invoice_no: optionalStr(),
      status: str(),
      created_at: str(),
      expires_at: optionalStr(),
      paid_at: optionalStr(),
      completed_at: optionalStr(),
      refund_amount: optionalNum(),
      refund_reason: optionalStr(),
      refund_requested_at: optionalStr(),
      refund_request_reason: optionalStr(),
      fail_reason: optionalStr(),
      payment_review_required: bool(),
      coupon: OrderCouponSchema.nullish().transform((value) => value ?? null),
      /** 待支付时网关才给：付款页 / 二维码 / USDT 精确地址与金额（换了电脑、本机没记下也能继续付） */
      pay_url: optionalStr(),
      qr_code: optionalStr(),
      crypto_amount: optionalStr(),
      crypto_address: optionalStr(),
      crypto_network: optionalStr(),
      crypto_token: optionalStr(),
      binance_pay: BinancePayDetailsSchema.nullish().transform(
        (v) => v ?? null,
      ),
      okx_pay: OkxPayDetailsSchema.nullish().transform((v) => v ?? null),
      server_time: optionalStr(),
      provider_instance_id: z
        .union([z.string(), z.number()])
        .nullish()
        .transform((value) =>
          value === null || value === undefined ? null : String(value),
        ),
    })
    .transform((order) => {
      if (order.server_time) recordServerTime(order.server_time);
      return {
        id: order.id,
        outTradeNo: order.out_trade_no,
        amount: order.amount,
        payAmount: order.pay_amount,
        feeRate: order.fee_rate,
        bonusAmount: order.bonus_amount,
        currency: order.currency,
        amountCurrency: order.amount_currency,
        paymentType: order.payment_type,
        paymentSubtype: order.payment_subtype,
        orderType: normalizePaymentOrderType(order.order_type),
        invoiceId: order.invoice_id,
        invoiceNo: order.invoice_no,
        status: order.status,
        createdAt: order.created_at,
        expiresAt: order.expires_at,
        paidAt: order.paid_at,
        completedAt: order.completed_at,
        refundAmount: order.refund_amount,
        refundReason: order.refund_reason,
        refundRequestedAt: order.refund_requested_at,
        refundRequestReason: order.refund_request_reason,
        failReason: order.fail_reason,
        /** 付了款但优惠券冲突，平台在人工核对（别再付一次） */
        reviewRequired:
          order.payment_review_required ||
          Boolean(order.coupon?.reviewRequired),
        coupon: order.coupon,
        /** 只认 https（站内相对路径按当前控制台补全）；不合规时当没有付款页 */
        payUrl: safePaymentUrl(order.pay_url, consoleOrigin),
        qrCode: order.qr_code,
        cryptoAmount: order.crypto_amount,
        cryptoAddress: order.crypto_address,
        cryptoNetwork: order.crypto_network,
        cryptoToken: order.crypto_token,
        binancePay: order.binance_pay,
        okxPay: order.okx_pay,
        serverTime: order.server_time,
        providerInstanceId: order.provider_instance_id,
      };
    });
}

const OrderSchema = createOrderSchema();

type ParsedPaymentOrder = z.output<typeof OrderSchema>;
export type PaymentOrder = Omit<
  ParsedPaymentOrder,
  | "invoiceId"
  | "invoiceNo"
  | "amountCurrency"
  | "paymentSubtype"
  | "refundRequestedAt"
  | "refundRequestReason"
  | "failReason"
  | "cryptoAmount"
  | "cryptoAddress"
  | "cryptoNetwork"
  | "cryptoToken"
  | "binancePay"
  | "okxPay"
  | "serverTime"
> & {
  invoiceId?: number | null;
  invoiceNo?: string | null;
  amountCurrency?: string | null;
  paymentSubtype?: string | null;
  refundRequestedAt?: string | null;
  refundRequestReason?: string | null;
  failReason?: string | null;
  cryptoAmount?: string | null;
  cryptoAddress?: string | null;
  cryptoNetwork?: string | null;
  cryptoToken?: string | null;
  binancePay?: BinancePayDetails | null;
  okxPay?: OkxPayDetails | null;
  serverTime?: string | null;
};

const CancelSchema = z.object({ message: str() }).transform((result) => ({
  /** 渠道那边其实已经付了（网关回 already_paid）：当成已付款 */
  alreadyPaid: result.message.trim().toLowerCase() === "already_paid",
}));

const TxHashSchema = z
  .object({
    accepted: bool(),
    can_submit: bool(true),
    retry_after: optionalNum(),
    message: str(),
  })
  .transform((result) => ({
    accepted: result.accepted,
    canSubmit: result.can_submit,
    retryAfter: result.retry_after,
    /** 网关给的中文说明（直接显示） */
    message: result.message,
  }));

const RefundProvidersSchema = z
  .object({ provider_instance_ids: list(z.union([z.string(), z.number()])) })
  .transform((result) => result.provider_instance_ids.map(String));

export interface CreateOrderInput {
  /** 输入的金额（支付币种）；网关自己算优惠和手续费 */
  amount: number;
  paymentType: string;
  /** 可选：支付子方式（如 Stripe 子方式 `card`/`alipay`/`wechat_pay`） */
  paymentSubtype?: string;
  /** 用的券（UserCoupon.id）；不用券时不给 */
  couponId?: number | null;
  /**
   * 幂等键（UUID）：同一次下单因为断网、超时重试时给同一个，网关不会建两单；
   * 金额、方式、券变了就是另一次下单，要换新的（见 wallet/payment/orderAttempt.ts）
   */
  idempotencyKey?: string;
  /** 可选：当前网关地址或主机名，用于推导同源 `return_url`（默认 `.com`） */
  relayBaseUrl?: string | null;
}

export interface CreateSubscriptionInput {
  planId: number;
  price: number;
  paymentType: string;
  paymentSubtype?: string;
  renewalMode: "extend" | "restart";
  /** 幂等键（UUID）；不给时每次调用新生成一个（每次都是一次新的下单） */
  idempotencyKey?: string;
  /** 可选：当前网关地址或主机名，用于推导同源 `return_url`（默认 `.com`） */
  relayBaseUrl?: string | null;
}

/** 新的一次下单用的幂等键 */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export interface OrderListQuery {
  page: number;
  pageSize: number;
  /** 不给 = 全部 */
  status?: string;
  /** 按订单号或 `#id` 搜索 */
  keyword?: string;
}

const orderPath = (id: number) => ({ id: String(id) });

export const paymentApi = {
  checkoutInfo: (): Promise<CheckoutInfo> =>
    relayCall("payment.checkoutInfo", CheckoutSchema),

  config: (): Promise<PaymentConfig> =>
    relayCall("payment.config", ConfigSchema),

  /** 余额充值下单（桌面端：不是手机、付完回到网关的结果页） */
  createTopUp: (input: CreateOrderInput): Promise<CreatedOrder> =>
    relayCall("payment.createOrder", createCreatedSchema(input.relayBaseUrl), {
      body: {
        amount: input.amount,
        payment_type: input.paymentType,
        ...(input.paymentSubtype?.trim()
          ? { payment_subtype: input.paymentSubtype.trim() }
          : {}),
        order_type: "balance",
        is_mobile: false,
        payment_source: "hosted_redirect",
        return_url: getPaymentReturnUrl(input.relayBaseUrl),
        ...(input.couponId && input.couponId > 0
          ? { coupon_id: input.couponId }
          : {}),
      },
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    }),

  /** 购买或续费订阅下单 */
  createSubscription: async (
    input: CreateSubscriptionInput,
  ): Promise<CreatedOrder> => {
    const order = await relayCall(
      "payment.createOrder",
      createCreatedSchema(input.relayBaseUrl),
      {
        body: {
          amount: input.price,
          payment_type: input.paymentType,
          ...(input.paymentSubtype?.trim()
            ? { payment_subtype: input.paymentSubtype.trim() }
            : {}),
          order_type: "subscription",
          plan_id: input.planId,
          renewal_mode: input.renewalMode,
          is_mobile: false,
          payment_source: "hosted_redirect",
          return_url: getPaymentReturnUrl(input.relayBaseUrl),
        },
        idempotencyKey: input.idempotencyKey ?? newIdempotencyKey(),
      },
    );
    return { ...order, orderType: "subscription" };
  },

  order: (id: number, relayBaseUrl?: string | null): Promise<PaymentOrder> =>
    relayCall("payment.order", createOrderSchema(relayBaseUrl), {
      path: orderPath(id),
    }),

  /** 让网关去渠道查一次（支付宝、微信）；付了的话顺手入账 */
  verify: (
    outTradeNo: string,
    relayBaseUrl?: string | null,
  ): Promise<PaymentOrder> =>
    relayCall("payment.verify", createOrderSchema(relayBaseUrl), {
      body: { out_trade_no: outTradeNo },
    }),

  /** Binance Pay UID 转账：提交币安回执单号（6–32 位数字）人工/自动核验入账 */
  binanceClaim: (
    id: number,
    binanceOrderId: string,
    relayBaseUrl?: string | null,
  ): Promise<PaymentOrder> =>
    relayCall("payment.binanceClaim", createOrderSchema(relayBaseUrl), {
      path: orderPath(id),
      body: { binance_order_id: binanceOrderId.trim() },
    }),

  cancel: (id: number): Promise<{ alreadyPaid: boolean }> =>
    relayCall("payment.cancel", CancelSchema, { path: orderPath(id) }),

  /** USDT：提交交易哈希，加快确认（入账仍以链上回调为准） */
  submitTransaction: (id: number, hash: string) =>
    relayCall("payment.verifyTransaction", TxHashSchema, {
      path: orderPath(id),
      body: { transaction_hash: hash },
    }),

  myOrders: (
    query: OrderListQuery,
    relayBaseUrl?: string | null,
  ): Promise<Page<PaymentOrder>> => {
    const keyword = query.keyword?.trim();
    return relayCall(
      "payment.myOrders",
      page(relayBaseUrl ? createOrderSchema(relayBaseUrl) : OrderSchema),
      {
        query: {
          page: String(query.page),
          page_size: String(query.pageSize),
          ...(query.status ? { status: query.status } : {}),
          ...(keyword ? { keyword } : {}),
        },
      },
    );
  },

  /** 能申请退款的渠道（订单的 providerInstanceId 在里面才能申请） */
  refundProviders: (): Promise<string[]> =>
    relayCall("payment.refundProviders", RefundProvidersSchema),

  requestRefund: async (id: number, reason: string): Promise<void> => {
    await relayCall("payment.requestRefund", z.unknown(), {
      path: orderPath(id),
      body: { reason },
    });
  },
};
