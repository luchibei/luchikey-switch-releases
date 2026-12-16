import type { TFunction } from "i18next";
import type { BadgeTone, StatusTone } from "@/components/luchikey/kit";
import { isRelayError } from "@/lib/api/relayAccount";
import type { CouponUsage, CouponUsageStatus } from "@/lib/api/relayCoupons";
import { orderStatusCodeLabel } from "../payment/orderStatus";

/**
 * 用券记录的搜索：网关对用户只按券 ID、订单 ID 全等匹配（邮箱子串对自己没有意义）。
 * 去掉首尾空白和一个开头的 #，必须是完整的正整数（前导 0 去掉）；空串 = 不搜。
 */
const ID_PATTERN = /^0*([1-9]\d{0,18})$/;

export type UsageSearch = { ok: true; value: string } | { ok: false };

export function parseUsageSearch(input: string): UsageSearch {
  const trimmed = input.trim().replace(/^#/, "").trim();
  if (trimmed === "") return { ok: true, value: "" };
  const match = ID_PATTERN.exec(trimmed);
  return match ? { ok: true, value: match[1] } : { ok: false };
}

/** 每种状态的颜色：锁定琥珀、已使用绿、已释放灰、待核对红、已确认蓝 */
const BADGE_TONE: Record<CouponUsageStatus, BadgeTone> = {
  reserved: "amber",
  used: "green",
  released: "slate",
  conflict: "danger",
  honored: "blue",
};

const PILL_TONE: Record<CouponUsageStatus, StatusTone> = {
  reserved: "warn",
  used: "ok",
  released: "off",
  conflict: "exhausted",
  honored: "info",
};

export const usageBadgeTone = (status: CouponUsageStatus | null): BadgeTone =>
  status ? BADGE_TONE[status] : "slate";

export const usagePillTone = (status: CouponUsageStatus | null): StatusTone =>
  status ? PILL_TONE[status] : "off";

/** 状态的字；网关新加的状态写原文 */
export function usageStatusLabel(t: TFunction, usage: CouponUsage): string {
  return usage.status
    ? t(`luchikey.coupons.usage.status.${usage.status}`)
    : usage.rawStatus || t("luchikey.coupons.status.unknown");
}

/**
 * 那一单的状态：冲突的单网关写的是 FAILED（付款已收到，等人工核对），这里固定写「待人工核对」，
 * 不写「失败」。
 */
export function usageOrderStatus(
  t: TFunction,
  usage: CouponUsage,
): string | null {
  if (usage.status === "conflict") {
    return t("luchikey.coupons.orders.status.review");
  }
  return orderStatusCodeLabel(t, usage.orderStatus);
}

/** 网关说筛选不对（400 COUPON_INVALID）：筛选要复位 */
export function isInvalidFilterError(error: unknown): boolean {
  return isRelayError(error) && error.reason === "COUPON_INVALID";
}
