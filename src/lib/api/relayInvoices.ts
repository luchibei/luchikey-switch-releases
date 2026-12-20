import { z } from "zod";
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
 * 自助开票（网关 `/api/v1/invoices/*`）：中转站充值订单（普票免费 / 专票 5% 余额扣费）
 * 与官方代充商店订单（普票 7% / 专票 10% 支付宝直付手续费，可选是否包含手续费）。
 */

export type InvoiceSourceType = "gateway" | "shop";
export type InvoiceType = "normal" | "special";
export type InvoiceStatus =
  | "awaiting_fee_payment"
  | "pending"
  | "processing"
  | "issued"
  | "rejected"
  | "cancelled"
  | "voided";
export type InvoiceFeePaymentMode = "free" | "balance" | "direct";
export type InvoiceFeeRefundStatus =
  | "none"
  | "refunded_auto"
  | "manual_required"
  | "refunded_manual";
export type InvoiceFileKind = "pdf" | "original";

export const INVOICE_STATUSES: readonly InvoiceStatus[] = [
  "awaiting_fee_payment",
  "pending",
  "processing",
  "issued",
  "rejected",
  "cancelled",
  "voided",
];

/** 官方代充直付手续费最低 1.00 元（与网关 shop_flow.go 一致） */
export const SHOP_DIRECT_FEE_MIN_CNY = 1;
/** 常用抬头最多 20 条 */
export const INVOICE_PROFILES_MAX = 20;

export const InvoiceTaxOptionSchema = z
  .object({
    label: str(),
    fee_rate: num(),
  })
  .transform((opt) => ({
    label: opt.label,
    feeRate: opt.fee_rate,
  }));

export type InvoiceTaxOption = z.output<typeof InvoiceTaxOptionSchema>;

export const InvoiceConfigSchema = z
  .object({
    start_at: str(),
    shop_start_at: str(),
    entities: list(z.string()),
    types: list(z.string()),
    tax_options: list(InvoiceTaxOptionSchema),
    min_amount: num(),
    items: list(z.string()),
    cycle_text: str(),
    notice: str(),
  })
  .transform((cfg) => ({
    startAt: cfg.start_at,
    shopStartAt: cfg.shop_start_at,
    entities: cfg.entities.filter((e) => e.trim() !== ""),
    types: cfg.types.filter(
      (t): t is InvoiceType => t === "normal" || t === "special",
    ),
    taxOptions: cfg.tax_options,
    minAmount: cfg.min_amount,
    items: cfg.items.filter((i) => i.trim() !== ""),
    cycleText: cfg.cycle_text,
    notice: cfg.notice,
  }));

export type InvoiceConfig = z.output<typeof InvoiceConfigSchema>;

export const InvoiceSummarySchema = z
  .object({
    enabled: bool(),
    config: InvoiceConfigSchema,
    max_orders: num(100),
    balance: num(),
  })
  .transform((summary) => ({
    enabled: summary.enabled,
    config: summary.config,
    maxOrders: summary.max_orders > 0 ? summary.max_orders : 100,
    balance: summary.balance,
  }));

export type InvoiceSummary = z.output<typeof InvoiceSummarySchema>;

export const InvoiceOrderSchema = z
  .object({
    id: num(),
    out_trade_no: str(),
    payment_type: str(),
    order_type: str("balance"),
    status: str(),
    pay_amount: num(),
    currency: str("CNY"),
    created_at: str(),
    paid_at: optionalStr(),
    eligible: bool(),
    blocked_reason: str(),
    invoice_id: optionalNum(),
    invoice_no: optionalStr(),
    invoice_status: optionalStr(),
  })
  .transform((order) => ({
    id: order.id,
    outTradeNo: order.out_trade_no,
    paymentType: order.payment_type,
    orderType: order.order_type,
    status: order.status,
    payAmount: order.pay_amount,
    currency: order.currency,
    createdAt: order.created_at,
    paidAt: order.paid_at,
    eligible: order.eligible,
    blockedReason: order.blocked_reason,
    invoiceId: order.invoice_id,
    invoiceNo: order.invoice_no,
    invoiceStatus: order.invoice_status,
  }));

export type InvoiceOrder = z.output<typeof InvoiceOrderSchema>;

export const InvoiceLinkedGatewayOrderSchema = z
  .object({
    id: num(),
    order_id: optionalNum(),
    out_trade_no: str(),
    payment_type: str(),
    order_type: str("balance"),
    status: str(),
    pay_amount: optionalNum(),
    amount: optionalNum(),
    currency: str("CNY"),
    created_at: str(),
    paid_at: optionalStr(),
  })
  .transform((o) => ({
    id: o.order_id ?? o.id,
    outTradeNo: o.out_trade_no,
    paymentType: o.payment_type,
    orderType: o.order_type,
    status: o.status,
    payAmount: o.pay_amount ?? o.amount ?? 0,
    currency: o.currency,
    createdAt: o.created_at,
    paidAt: o.paid_at,
  }));

export type InvoiceLinkedGatewayOrder = z.output<
  typeof InvoiceLinkedGatewayOrderSchema
>;

export const InvoiceLinkedExternalOrderSchema = z
  .object({
    order_no: optionalStr(),
    external_order_no: optionalStr(),
    amount: optionalNum(),
    pay_amount: optionalNum(),
    total_amount: optionalNum(),
    currency: str("CNY"),
    paid_at: optionalStr(),
    created_at: optionalStr(),
    order_title: optionalStr(),
    title: optionalStr(),
    product_summary: optionalStr(),
  })
  .transform((o) => ({
    orderNo: o.order_no ?? o.external_order_no ?? "",
    amount: o.amount ?? o.total_amount ?? o.pay_amount ?? 0,
    currency: o.currency,
    paidAt: o.paid_at,
    createdAt: o.created_at,
    summary: o.order_title ?? o.product_summary ?? o.title ?? null,
  }));

export type InvoiceLinkedExternalOrder = z.output<
  typeof InvoiceLinkedExternalOrderSchema
>;

function normalizeSourceType(raw: string): InvoiceSourceType {
  return raw === "shop" ? "shop" : "gateway";
}

function normalizeInvoiceType(raw: string): InvoiceType {
  return raw === "special" ? "special" : "normal";
}

function normalizeFeePaymentMode(raw: string): InvoiceFeePaymentMode {
  if (raw === "balance" || raw === "direct") return raw;
  return "free";
}

function normalizeFeeRefundStatus(raw: string): InvoiceFeeRefundStatus {
  if (
    raw === "refunded_auto" ||
    raw === "manual_required" ||
    raw === "refunded_manual"
  ) {
    return raw;
  }
  return "none";
}

function normalizeInvoiceStatus(raw: string): InvoiceStatus {
  if ((INVOICE_STATUSES as readonly string[]).includes(raw)) {
    return raw as InvoiceStatus;
  }
  return "pending";
}

export const InvoiceSchema = z
  .object({
    id: num(),
    invoice_no: str(),
    source_type: str("gateway"),
    status: str("pending"),
    type: str("normal"),
    entity: str(),
    tax_label: str(),
    fee_rate: num(),
    order_amount: num(),
    amount: num(),
    fee: num(),
    include_fee: bool(),
    fee_payment_mode: str("free"),
    fee_payment_order_no: optionalStr(),
    fee_paid_at: optionalStr(),
    fee_expires_at: optionalStr(),
    fee_refunded_at: optionalStr(),
    fee_refund_status: str("none"),
    fee_refund_ref: optionalStr(),
    fee_refund_note: optionalStr(),
    order_count: num(),
    title: str(),
    tax_no: str(),
    item_name: str(),
    spec: str(),
    unit: str(),
    remark: str(),
    official_no: str(),
    reason: str(),
    files: list(z.string()),
    issued_at: optionalStr(),
    closed_at: optionalStr(),
    created_at: str(),
    updated_at: str(),
    pay_url: optionalStr(),
    qr_code: optionalStr(),
    orders: list(InvoiceLinkedGatewayOrderSchema),
    external_orders: list(InvoiceLinkedExternalOrderSchema),
  })
  .transform((inv) => ({
    id: inv.id,
    invoiceNo: inv.invoice_no,
    sourceType: normalizeSourceType(inv.source_type),
    status: normalizeInvoiceStatus(inv.status),
    type: normalizeInvoiceType(inv.type),
    entity: inv.entity,
    taxLabel: inv.tax_label,
    feeRate: inv.fee_rate,
    orderAmount: inv.order_amount,
    amount: inv.amount,
    fee: inv.fee,
    includeFee: inv.include_fee,
    feePaymentMode: normalizeFeePaymentMode(inv.fee_payment_mode),
    feePaymentOrderNo: inv.fee_payment_order_no,
    feePaidAt: inv.fee_paid_at,
    feeExpiresAt: inv.fee_expires_at,
    feeRefundedAt: inv.fee_refunded_at,
    feeRefundStatus: normalizeFeeRefundStatus(inv.fee_refund_status),
    feeRefundRef: inv.fee_refund_ref,
    feeRefundNote: inv.fee_refund_note,
    orderCount: inv.order_count,
    title: inv.title,
    taxNo: inv.tax_no,
    itemName: inv.item_name,
    spec: inv.spec,
    unit: inv.unit,
    remark: inv.remark,
    officialNo: inv.official_no,
    reason: inv.reason,
    files: inv.files.filter(
      (f): f is InvoiceFileKind => f === "pdf" || f === "original",
    ),
    issuedAt: inv.issued_at,
    closedAt: inv.closed_at,
    createdAt: inv.created_at,
    updatedAt: inv.updated_at,
    payUrl: inv.pay_url,
    qrCode: inv.qr_code,
    orders: inv.orders,
    externalOrders: inv.external_orders,
  }));

export type Invoice = z.output<typeof InvoiceSchema>;

export const InvoiceProfileSchema = z
  .object({
    id: num(),
    title: str(),
    tax_no: str(),
    is_default: bool(),
    created_at: str(),
    updated_at: str(),
  })
  .transform((p) => ({
    id: p.id,
    title: p.title,
    taxNo: p.tax_no,
    isDefault: p.is_default,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  }));

export type InvoiceProfile = z.output<typeof InvoiceProfileSchema>;

export interface InvoiceQuote {
  sourceType: InvoiceSourceType;
  type: InvoiceType;
  orderAmount: number;
  amount: number;
  fee: number;
  feeRate: number;
  includeFee: boolean;
  feePaymentMode: InvoiceFeePaymentMode;
  taxLabel: string;
}

/**
 * 与网关 `config.go` 一致的整数分计费逻辑：
 * - 中转站（gateway）：`includeFee` 恒为 `false`；普票 0%（free）、专票 5%（balance，优先读 config 对应档位）。
 * - 官方代充（shop）：锁定普票 7%、专票 10%（direct 支付宝直付）。
 *   - `includeFee = false`：`amount = A`，`fee = round2(A * r / 100)`
 *   - `includeFee = true`：`amount = Math.round(orderCents / (1 - r / 100)) / 100`，`fee = (amountCents - orderCents) / 100`
 */
export function calcInvoiceQuote(
  source: InvoiceSourceType,
  type: InvoiceType,
  orderAmount: number,
  includeFee: boolean,
  config?: Pick<InvoiceConfig, "taxOptions"> | null,
): InvoiceQuote {
  const safeOrderAmount =
    Number.isFinite(orderAmount) && orderAmount > 0 ? orderAmount : 0;
  const orderCents = Math.round(safeOrderAmount * 100);
  const effectiveIncludeFee = source === "shop" && includeFee;

  const matchedOption = config?.taxOptions?.find((opt) =>
    type === "normal" ? opt.feeRate === 0 : opt.feeRate > 0,
  );
  const taxLabel =
    matchedOption?.label?.trim() || (type === "special" ? "专票" : "普票");

  let feeRate: number;
  let feePaymentMode: InvoiceFeePaymentMode;
  if (source === "shop") {
    feeRate = type === "special" ? 10 : 7;
    feePaymentMode = "direct";
  } else if (type === "special") {
    feeRate =
      matchedOption && matchedOption.feeRate > 0 ? matchedOption.feeRate : 5;
    feePaymentMode = feeRate > 0 ? "balance" : "free";
  } else {
    feeRate = 0;
    feePaymentMode = "free";
  }

  let amountCents: number;
  let feeCents: number;
  if (orderCents === 0 || feeRate <= 0) {
    amountCents = orderCents;
    feeCents = 0;
  } else if (effectiveIncludeFee && feeRate < 100) {
    amountCents = Math.round(orderCents / (1 - feeRate / 100));
    feeCents = amountCents - orderCents;
  } else {
    amountCents = orderCents;
    feeCents = Math.round((orderCents * feeRate) / 100);
  }

  return {
    sourceType: source,
    type,
    orderAmount: orderCents / 100,
    amount: amountCents / 100,
    fee: feeCents / 100,
    feeRate,
    includeFee: effectiveIncludeFee,
    feePaymentMode,
    taxLabel,
  };
}

export interface CreateInvoiceInput {
  sourceType: InvoiceSourceType;
  orderIds?: number[];
  externalOrderNos?: string[];
  includeFee?: boolean;
  type: InvoiceType;
  entity: string;
  taxLabel: string;
  title: string;
  taxNo?: string;
  itemName: string;
  spec?: string;
  unit?: string;
  remark?: string;
  expectedAmount: number;
  expectedFee: number;
  /** 必填 36 位 UUID 幂等键（同一次表单提交网络重试复用，业务拒单后轮换） */
  idempotencyKey: string;
}

export interface UpdateInvoiceHeaderInput {
  title: string;
  taxNo?: string;
  itemName: string;
  spec?: string;
  unit?: string;
  remark?: string;
}

export interface InvoiceProfileInput {
  title: string;
  taxNo?: string;
  isDefault?: boolean;
}

export const invoicesApi = {
  summary: (): Promise<InvoiceSummary> =>
    relayCall("invoices.summary", InvoiceSummarySchema),

  list: (query?: {
    status?: InvoiceStatus | "";
    invoiceNo?: string;
    page?: number;
    pageSize?: number;
  }): Promise<Page<Invoice>> =>
    relayCall("invoices.list", page(InvoiceSchema), {
      query: {
        ...(query?.status ? { status: query.status } : {}),
        ...(query?.invoiceNo?.trim()
          ? { invoice_no: query.invoiceNo.trim() }
          : {}),
        ...(query?.page ? { page: String(query.page) } : {}),
        ...(query?.pageSize ? { page_size: String(query.pageSize) } : {}),
      },
    }),

  orders: (query?: {
    ids?: readonly number[];
    state?: "" | "eligible" | "invoiced";
    page?: number;
    pageSize?: number;
  }): Promise<Page<InvoiceOrder>> =>
    relayCall("invoices.orders", page(InvoiceOrderSchema), {
      query: {
        ...(query?.ids && query.ids.length > 0
          ? { ids: query.ids.join(",") }
          : {}),
        ...(query?.state ? { state: query.state } : {}),
        ...(query?.page ? { page: String(query.page) } : {}),
        ...(query?.pageSize ? { page_size: String(query.pageSize) } : {}),
      },
    }),

  get: (id: number): Promise<Invoice> =>
    relayCall("invoices.get", InvoiceSchema, { path: { id: String(id) } }),

  create: (input: CreateInvoiceInput): Promise<Invoice> =>
    relayCall("invoices.create", InvoiceSchema, {
      idempotencyKey: input.idempotencyKey,
      body: {
        source_type: input.sourceType,
        ...(input.sourceType === "shop"
          ? { external_order_nos: input.externalOrderNos ?? [] }
          : { order_ids: input.orderIds ?? [] }),
        include_fee: input.sourceType === "shop" ? Boolean(input.includeFee) : false,
        type: input.type,
        entity: input.entity,
        tax_label: input.taxLabel,
        title: input.title,
        tax_no: input.taxNo ?? "",
        item_name: input.itemName,
        spec: input.spec ?? "",
        unit: input.unit ?? "",
        remark: input.remark ?? "",
        expected_amount: input.expectedAmount,
        expected_fee: input.expectedFee,
      },
    }),

  updateHeader: (
    id: number,
    input: UpdateInvoiceHeaderInput,
  ): Promise<Invoice> =>
    relayCall("invoices.updateHeader", InvoiceSchema, {
      path: { id: String(id) },
      body: {
        title: input.title,
        tax_no: input.taxNo ?? "",
        item_name: input.itemName,
        spec: input.spec ?? "",
        unit: input.unit ?? "",
        remark: input.remark ?? "",
      },
    }),

  payFee: (id: number): Promise<Invoice> =>
    relayCall("invoices.payFee", InvoiceSchema, {
      path: { id: String(id) },
    }),

  cancel: (id: number): Promise<Invoice> =>
    relayCall("invoices.cancel", InvoiceSchema, {
      path: { id: String(id) },
    }),

  listProfiles: (): Promise<InvoiceProfile[]> =>
    relayCall("invoices.profiles.list", list(InvoiceProfileSchema)),

  createProfile: (input: InvoiceProfileInput): Promise<InvoiceProfile> =>
    relayCall("invoices.profiles.create", InvoiceProfileSchema, {
      body: {
        title: input.title,
        tax_no: input.taxNo ?? "",
        is_default: Boolean(input.isDefault),
      },
    }),

  updateProfile: (
    id: number,
    input: InvoiceProfileInput,
  ): Promise<InvoiceProfile> =>
    relayCall("invoices.profiles.update", InvoiceProfileSchema, {
      path: { id: String(id) },
      body: {
        title: input.title,
        tax_no: input.taxNo ?? "",
        is_default: Boolean(input.isDefault),
      },
    }),

  deleteProfile: (id: number): Promise<{ deleted: boolean }> =>
    relayCall(
      "invoices.profiles.delete",
      z.object({ deleted: bool(true) }).transform((r) => ({ deleted: r.deleted })),
      { path: { id: String(id) } },
    ),
};
