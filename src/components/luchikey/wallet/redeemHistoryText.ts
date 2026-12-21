import type { TFunction } from "i18next";
import { REDEEM_TYPES, type RedeemRecord } from "@/lib/api/relayRedeem";
import { formatCount, formatUsd } from "@/lib/luchikey/format";
import { getCachedDateTimeFormat } from "@/lib/luchikey/intlCache";

/** 兑换码只露前几位，完整的用「复制」拿 */
export const REDEEM_CODE_VISIBLE_CHARS = 8;
/** 减号用真正的减号（−），和加号一样宽 */
const MINUS = "−";

type RedeemType = (typeof REDEEM_TYPES)[number];

const KNOWN_TYPES: ReadonlySet<string> = new Set<string>(REDEEM_TYPES);

function isKnownType(type: string): type is RedeemType {
  return KNOWN_TYPES.has(type);
}

/** 记录的大类：决定图标、颜色和数值怎么写 */
export type RedeemKind =
  | "balance"
  | "concurrency"
  | "subscription"
  | "invitation"
  | "other";

const KIND_OF_TYPE: Readonly<Record<RedeemType, RedeemKind>> = {
  balance: "balance",
  affiliate_balance: "balance",
  invoice_fee: "balance",
  auto_credit: "balance",
  admin_balance: "balance",
  concurrency: "concurrency",
  admin_concurrency: "concurrency",
  subscription: "subscription",
  invitation: "invitation",
};

export function redeemKind(type: string): RedeemKind {
  return isKnownType(type) ? KIND_OF_TYPE[type] : "other";
}

/** 类型的名字；网关以后加的、不认识的类型原样显示 */
export function redeemTypeLabel(t: TFunction, type: string): string {
  return isKnownType(type) ? t(`luchikey.redeemHistory.types.${type}`) : type;
}

/** 数值的语气：加（绿）、减（红）、不分加减（订阅天数） */
export type RedeemValueTone = "gain" | "loss" | "neutral";

export interface RedeemValue {
  text: string;
  tone: RedeemValueTone;
}

function signed(value: number, magnitude: string): RedeemValue {
  if (value > 0) return { text: `+${magnitude}`, tone: "gain" };
  if (value < 0) return { text: `${MINUS}${magnitude}`, tone: "loss" };
  return { text: magnitude, tone: "neutral" };
}

/**
 * 这条记录带来了什么：余额类 +$x / −$x（管理员可能扣），并发 +N，订阅「N 天」；
 * 邀请码没有数值。不认识的类型有数值时照样写出带正负号的数。
 */
export function redeemValue(
  t: TFunction,
  record: RedeemRecord,
  locale: string,
): RedeemValue | null {
  switch (redeemKind(record.type)) {
    case "balance":
      return signed(record.value, formatUsd(Math.abs(record.value), locale));
    case "concurrency":
      return signed(record.value, formatCount(Math.abs(record.value), locale));
    case "subscription":
      // 传 count：英文 1 天写「1 day」，不是「1 days」（文案键是 days_one / days_other）
      return {
        text: t("luchikey.redeemHistory.days", { count: record.validityDays }),
        tone: "neutral",
      };
    case "invitation":
      return null;
    default:
      return record.value === 0
        ? null
        : signed(record.value, formatCount(Math.abs(record.value), locale));
  }
}

/** 打码的兑换码：前 8 个字符 + 「…」（按码位切，不切半个字） */
export function maskRedeemCode(code: string): string {
  const chars = Array.from(code);
  return chars.length > REDEEM_CODE_VISIBLE_CHARS
    ? `${chars.slice(0, REDEEM_CODE_VISIBLE_CHARS).join("")}…`
    : code;
}

/** 兑换的时间：今年的不写年份，往年的写上；认不出的原样返回 */
export function formatRedeemTime(
  value: string,
  locale: string,
  now: Date = new Date(),
): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const sameYear = date.getFullYear() === now.getFullYear();
  const options: Intl.DateTimeFormatOptions = {
    year: sameYear ? undefined : "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  };
  return getCachedDateTimeFormat(
    locale,
    options,
    sameYear ? `${locale}::redeem-mdhm` : `${locale}::redeem-ymdhm`,
  ).format(date);
}
