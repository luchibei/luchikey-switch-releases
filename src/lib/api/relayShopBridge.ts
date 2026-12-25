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
 * 官方代充商店订单代理（网关 `GET /api/v1/shop-bridge/orders`）：
 * 用于「我的订单 → 商店订单」查看发卡卡密、一键兑换，以及「自助开票 → 官方代充订单」选单开票。
 */

export const ShopBridgeProductSchema = z
  .object({
    product_id: num(),
    slug: str(),
    title: str(),
    quantity: num(1),
    unit_price: num(),
    sku_name: optionalStr(),
  })
  .transform((p) => ({
    productId: p.product_id,
    slug: p.slug,
    title: p.title,
    quantity: p.quantity,
    unitPrice: p.unit_price,
    skuName: p.sku_name,
  }));

export const ShopBridgeOrderSchema = z
  .object({
    order_no: str(),
    created_at: str(),
    paid_at: optionalStr(),
    status: str(),
    currency: str("CNY"),
    total_amount: num(),
    payment_fee_amount: optionalNum(),
    online_paid_amount: num(),
    wallet_paid_amount: num(),
    refunded_amount: num(),
    has_refund_record: bool(),
    products: list(ShopBridgeProductSchema),
    fulfillment_payload: optionalStr(),
    redemption_url: optionalStr(),
    redemption_kind: optionalStr(),
    invoice_eligible: bool(),
    invoice_blocked_reason: optionalStr(),
    invoice_no: optionalStr(),
    invoice_status: optionalStr(),
  })
  .transform((o) => ({
    orderNo: o.order_no,
    createdAt: o.created_at,
    paidAt: o.paid_at,
    status: o.status,
    currency: o.currency,
    totalAmount: o.total_amount,
    paymentFeeAmount: o.payment_fee_amount ?? 0,
    onlinePaidAmount: o.online_paid_amount,
    walletPaidAmount: o.wallet_paid_amount,
    refundedAmount: o.refunded_amount,
    hasRefundRecord: o.has_refund_record,
    products: o.products,
    fulfillmentPayload: o.fulfillment_payload,
    redemptionUrl: o.redemption_url,
    redemptionKind: o.redemption_kind,
    invoiceEligible: o.invoice_eligible,
    invoiceBlockedReason: o.invoice_blocked_reason ?? "",
    invoiceNo: o.invoice_no,
    invoiceStatus: o.invoice_status,
  }));

export type ShopBridgeOrder = z.output<typeof ShopBridgeOrderSchema>;

const ShopBridgePageSchema = z
  .object({
    items: list(ShopBridgeOrderSchema),
    total: num(),
    page: num(1),
    page_size: num(20),
    pages: num(),
  })
  .transform((value): Page<ShopBridgeOrder> => {
    const pageSize = value.page_size > 0 ? value.page_size : 20;
    const pages =
      value.pages > 0 ? value.pages : Math.ceil(value.total / pageSize);
    return {
      items: value.items,
      total: value.total,
      page: value.page,
      pageSize,
      pages,
    };
  });

export interface FetchShopBridgeOrdersInput {
  page?: number;
  pageSize?: number;
  invoicableOnly?: boolean;
}

export function fetchShopBridgeOrders(
  input: FetchShopBridgeOrdersInput = {},
): Promise<Page<ShopBridgeOrder>> {
  return relayCall("shopBridge.orders", ShopBridgePageSchema, {
    query: {
      ...(input.page ? { page: String(input.page) } : {}),
      ...(input.pageSize ? { page_size: String(input.pageSize) } : {}),
      ...(input.invoicableOnly !== undefined
        ? { invoicable_only: input.invoicableOnly ? "true" : "false" }
        : {}),
    },
  });
}

export const ShopGuestClaimResultSchema = z
  .object({
    order_no: str(),
    claimed: bool(true),
  })
  .transform((res) => ({
    orderNo: res.order_no,
    claimed: res.claimed,
  }));

export type ShopGuestClaimResult = z.output<typeof ShopGuestClaimResultSchema>;

export interface ClaimShopGuestOrderInput {
  orderNo: string;
  guestEmail: string;
  guestPassword: string;
}

/** 认领已支付的游客商店订单至当前登录账号（密码仅用于本次校验，不落盘、不持久化） */
export function claimShopGuestOrder(
  input: ClaimShopGuestOrderInput,
): Promise<ShopGuestClaimResult> {
  return relayCall("shopBridge.claimGuestOrder", ShopGuestClaimResultSchema, {
    body: {
      order_no: input.orderNo.trim(),
      guest_email: input.guestEmail.trim().toLowerCase(),
      guest_password: input.guestPassword.trim(),
    },
  });
}
