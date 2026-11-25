import { z } from "zod";
import type {
  BonusMode,
  BonusTier,
  PayMethodLimits,
} from "@/lib/luchikey/payment";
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
export const PAYMENT_RETURN_URL = "https://sub2api.luchikey.com/payment/result";

const MethodSchema = z
  .object({
    payment_type: str(),
    display_name: str(),
    currency: str("CNY"),
    fee_rate: num(),
    fee_rate_min: optionalNum(),
    fee_rate_max: optionalNum(),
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
      singleMin: method.single_min,
      singleMax: method.single_max,
    }),
  );

export interface PayMethod extends PayMethodLimits {
  displayName: string;
  available: boolean;
}

const TierSchema = z
  .object({ min_amount: num(), bonus_percent: num() })
  .transform(
    (tier): BonusTier => ({
      minAmount: tier.min_amount,
      percent: tier.bonus_percent,
    }),
  );

const CheckoutSchema = z
  .object({
    methods: z.record(z.string(), MethodSchema).nullish(),
    global_min: num(),
    global_max: num(),
    balance_disabled: bool(),
    balance_recharge_multiplier: num(1),
    recharge_fee_rate: num(),
    recharge_bonus_tiers: list(TierSchema),
    recharge_bonus_notice: optionalStr(),
    campaign_bonus_active: bool(),
    campaign_bonus_rate: num(),
    help_text: optionalStr(),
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
    bonusTiers: info.recharge_bonus_tiers,
    bonusNotice: info.campaign_bonus_active ? info.recharge_bonus_notice : null,
    /** 充值返现活动（网关确认这个账号有资格）：按比例统一赠送，没给比例时 10%（和网页控制台一样） */
    campaign: info.campaign_bonus_active
      ? {
          rate: info.campaign_bonus_rate > 0 ? info.campaign_bonus_rate : 0.1,
        }
      : null,
    helpText: info.help_text,
  }));

export type CheckoutInfo = z.output<typeof CheckoutSchema>;

/** `checkout-info` 不带优惠模式，要从 `config` 取（网页控制台漏了这一步，总按赠送模式预览） */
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

const CreatedSchema = z
  .object({
    order_id: num(),
    out_trade_no: str(),
    amount: num(),
    pay_amount: num(),
    fee_rate: num(),
    bonus_amount: num(),
    status: str("PENDING"),
    payment_type: str(),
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
  })
  .transform((order) => ({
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
    currency: order.currency,
    payUrl: order.pay_url,
    qrCode: order.qr_code,
    /** 银行卡（Stripe、Airwallex）才有：要在网页里填卡 */
    hasCardSecret: Boolean(order.client_secret),
    expiresAt: order.expires_at,
    paymentMode: order.payment_mode,
    cryptoAmount: order.crypto_amount,
    cryptoAddress: order.crypto_address,
    cryptoNetwork: order.crypto_network,
    cryptoToken: order.crypto_token,
  }));

export type CreatedOrder = z.output<typeof CreatedSchema>;

const OrderSchema = z
  .object({
    id: num(),
    out_trade_no: str(),
    amount: num(),
    pay_amount: num(),
    fee_rate: num(),
    bonus_amount: num(),
    currency: optionalStr(),
    payment_type: str(),
    order_type: str("balance"),
    status: str(),
    created_at: str(),
    expires_at: optionalStr(),
    paid_at: optionalStr(),
    completed_at: optionalStr(),
    refund_amount: optionalNum(),
    provider_instance_id: z
      .union([z.string(), z.number()])
      .nullish()
      .transform((value) =>
        value === null || value === undefined ? null : String(value),
      ),
  })
  .transform((order) => ({
    id: order.id,
    outTradeNo: order.out_trade_no,
    amount: order.amount,
    payAmount: order.pay_amount,
    feeRate: order.fee_rate,
    bonusAmount: order.bonus_amount,
    currency: order.currency,
    paymentType: order.payment_type,
    orderType: order.order_type,
    status: order.status,
    createdAt: order.created_at,
    expiresAt: order.expires_at,
    paidAt: order.paid_at,
    completedAt: order.completed_at,
    refundAmount: order.refund_amount,
    providerInstanceId: order.provider_instance_id,
  }));

export type PaymentOrder = z.output<typeof OrderSchema>;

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
}

export interface OrderListQuery {
  page: number;
  pageSize: number;
  /** 不给 = 全部 */
  status?: string;
}

const orderPath = (id: number) => ({ id: String(id) });

export const paymentApi = {
  checkoutInfo: (): Promise<CheckoutInfo> =>
    relayCall("payment.checkoutInfo", CheckoutSchema),

  config: (): Promise<PaymentConfig> =>
    relayCall("payment.config", ConfigSchema),

  /** 余额充值下单（桌面端：不是手机、付完回到网关的结果页） */
  createTopUp: (input: CreateOrderInput): Promise<CreatedOrder> =>
    relayCall("payment.createOrder", CreatedSchema, {
      body: {
        amount: input.amount,
        payment_type: input.paymentType,
        order_type: "balance",
        is_mobile: false,
        payment_source: "hosted_redirect",
        return_url: PAYMENT_RETURN_URL,
      },
    }),

  order: (id: number): Promise<PaymentOrder> =>
    relayCall("payment.order", OrderSchema, { path: orderPath(id) }),

  /** 让网关去渠道查一次（支付宝、微信）；付了的话顺手入账 */
  verify: (outTradeNo: string): Promise<PaymentOrder> =>
    relayCall("payment.verify", OrderSchema, {
      body: { out_trade_no: outTradeNo },
    }),

  cancel: (id: number): Promise<{ alreadyPaid: boolean }> =>
    relayCall("payment.cancel", CancelSchema, { path: orderPath(id) }),

  /** USDT：提交交易哈希，加快确认（入账仍以链上回调为准） */
  submitTransaction: (id: number, hash: string) =>
    relayCall("payment.verifyTransaction", TxHashSchema, {
      path: orderPath(id),
      body: { transaction_hash: hash },
    }),

  myOrders: (query: OrderListQuery): Promise<Page<PaymentOrder>> =>
    relayCall("payment.myOrders", page(OrderSchema), {
      query: {
        page: String(query.page),
        page_size: String(query.pageSize),
        ...(query.status ? { status: query.status } : {}),
      },
    }),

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
