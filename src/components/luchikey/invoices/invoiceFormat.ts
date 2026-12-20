import type { TFunction } from "i18next";
import type { StatusTone } from "@/components/luchikey/kit";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  calcInvoiceQuote,
  type InvoiceFeeRefundStatus,
  type InvoiceStatus,
} from "@/lib/api/relayInvoices";
import { formatPayAmount } from "@/lib/luchikey/payment";

export { calcInvoiceQuote };

export const TAX_NO_REGEX = /^[0-9A-Z]{15,20}$/;

/** 规范化税号：兼容全角字符，去掉所有空白并转为大写 */
export function normalizeTaxNo(raw: string): string {
  return raw.normalize("NFKC").replace(/\s+/g, "").toUpperCase();
}

export function isValidTaxNo(raw: string): boolean {
  const normalized = normalizeTaxNo(raw);
  return TAX_NO_REGEX.test(normalized);
}

/** 人民币金额格式化（固定两位小数） */
export function formatCny(amount: number, locale = "zh"): string {
  return formatPayAmount(amount, "CNY", locale);
}

const STATUS_TONES: Record<InvoiceStatus, StatusTone> = {
  awaiting_fee_payment: "warn",
  pending: "warn",
  processing: "info",
  issued: "ok",
  rejected: "exhausted",
  cancelled: "off",
  voided: "off",
};

const STATUS_DEFAULTS: Record<InvoiceStatus, string> = {
  awaiting_fee_payment: "待支付手续费",
  pending: "待审核",
  processing: "开票中",
  issued: "已开具",
  rejected: "已驳回",
  cancelled: "已取消",
  voided: "已作废",
};

export function invoiceStatusTone(status: string): StatusTone {
  return STATUS_TONES[status as InvoiceStatus] ?? "off";
}

export function invoiceStatusLabel(t: TFunction, status: string): string {
  const fallback = STATUS_DEFAULTS[status as InvoiceStatus] ?? status;
  return t(`luchikey.invoices.status.${status}`, { defaultValue: fallback });
}

const REFUND_TONES: Record<InvoiceFeeRefundStatus, StatusTone> = {
  none: "off",
  refunded_auto: "ok",
  manual_required: "warn",
  refunded_manual: "ok",
};

const REFUND_DEFAULTS: Record<InvoiceFeeRefundStatus, string> = {
  none: "无退款",
  refunded_auto: "手续费已原路退回",
  manual_required: "手续费待人工退款",
  refunded_manual: "手续费已人工退回",
};

export function feeRefundStatusTone(status: InvoiceFeeRefundStatus): StatusTone {
  return REFUND_TONES[status] ?? "off";
}

export function feeRefundStatusLabel(
  t: TFunction,
  status: InvoiceFeeRefundStatus,
): string {
  return t(`luchikey.invoices.refundStatus.${status}`, {
    defaultValue: REFUND_DEFAULTS[status] ?? status,
  });
}

const BLOCKED_DEFAULTS: Record<string, string> = {
  invoiced: "已开票或申请中",
  already_invoiced: "已开票或申请中",
  locked: "开票锁定中",
  not_completed: "订单未完成或已退款",
  status_not_completed: "订单未完成",
  unsupported_payment: "该支付方式或订单类型不支持自助开票",
  currency_not_cny: "仅支持人民币（CNY）订单开票",
  currency_unsupported: "仅支持人民币（CNY）订单开票",
  before_start: "订单支付时间早于自助开票起始日期",
  paid_at_before_cutoff: "订单支付时间早于自助开票起始日期",
  missing_paid_at: "缺少订单支付时间",
  has_refund: "订单存在退款记录，不可开票",
  refunded: "订单已退款，不可开票",
  order_not_found: "未找到该订单",
  child_order: "子订单请随主订单一起开票",
};

export function invoiceBlockedReasonText(
  t: TFunction,
  reason?: string | null,
): string {
  const code = (reason ?? "").trim();
  if (!code) return "";
  const fallback = BLOCKED_DEFAULTS[code] ?? "该订单暂不可开票";
  return t(`luchikey.invoices.blocked.${code}`, { defaultValue: fallback });
}

export function formatInvoiceCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * 区分业务拒绝与网络/未决错误：业务拒绝（`INVOICE_*` / `SHOP_BRIDGE_UNAVAILABLE` / 4xx）
 * 需要轮换新的 `Idempotency-Key` 并刷新配置/订单列表；网络超时等未决错误保留原幂等键防重。
 */
export function isInvoiceBusinessRefusal(error: unknown): boolean {
  if (!isRelayError(error)) return false;
  const reason = error.reason ?? "";
  if (reason.startsWith("INVOICE_") || reason === "SHOP_BRIDGE_UNAVAILABLE") {
    return true;
  }
  return (
    error.kind === "invalidRequest" ||
    error.kind === "conflict" ||
    error.kind === "forbidden" ||
    error.kind === "notFound"
  );
}

/** 码位数（与 Go `utf8.RuneCountInString` 一致） */
export function runeLength(text: string): number {
  return [...text].length;
}
