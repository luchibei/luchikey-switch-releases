import type { TFunction } from "i18next";
import type { StatusTone } from "@/components/luchikey/kit";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  TICKET_BODY_MAX,
  TICKET_STATUSES,
  TICKET_TITLE_MAX,
  type TicketBanState,
  type TicketStatus,
} from "@/lib/api/relayTickets";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { formatWait, relayErrorMessage } from "@/lib/luchikey/relayErrors";

/**
 * 工单界面上的文字：状态、「多久以前」、网关原因码的提示。网关的原文（多是英文、带内部细节）
 * 不直接给用户看；不认识的原因码退回通用的 `relayErrorMessage`。
 */

const T = "luchikey.tickets";

// ── 状态 ──────────────────────────────────────────────────────────────────

const STATUS_TONE: Readonly<Record<TicketStatus, StatusTone>> = {
  pending: "info",
  processing: "cyan",
  replied: "ok",
  closed: "off",
};

/** 网关现在的四种状态；以后多出来的按原文显示、灰色 */
export function isKnownStatus(status: string): status is TicketStatus {
  return (TICKET_STATUSES as readonly string[]).includes(status);
}

export function statusTone(status: string): StatusTone {
  return isKnownStatus(status) ? STATUS_TONE[status] : "off";
}

export function statusLabel(t: TFunction, status: string): string {
  return isKnownStatus(status) ? t(`${T}.status.${status}`) : status;
}

export function isClosedStatus(status: string): boolean {
  return status === "closed";
}

// ── 网关的原因码 ──────────────────────────────────────────────────────────

/** 不带数字的原因码 → `errors.*` 的键 */
const REASON_KEYS = new Map<string, string>([
  ["SUPPORT_TICKET_TITLE_REQUIRED", "titleRequired"],
  ["SUPPORT_TICKET_BODY_REQUIRED", "bodyRequired"],
  ["SUPPORT_TICKET_CATEGORY_INVALID", "categoryInvalid"],
  ["SUPPORT_TICKET_DAILY_LIMIT", "dailyLimit"],
  ["SUPPORT_TICKET_FULL", "full"],
  ["SUPPORT_TICKET_CLOSED", "closed"],
  ["SUPPORT_TICKET_NOT_CLOSED", "notClosed"],
  ["SUPPORT_TICKET_NOT_FOUND", "notFound"],
  ["SUPPORT_TICKET_DISABLED", "disabled"],
  ["SUPPORT_TICKET_BANNED", "banned"],
  ["SUPPORT_TICKET_ATTACHMENT_NOT_FOUND", "attachmentNotFound"],
  ["SUPPORT_TICKET_ATTACHMENT_TYPE_INVALID", "attachmentTypeInvalid"],
  ["SUPPORT_TICKET_ATTACHMENT_TOO_LARGE", "attachmentTooLarge"],
  ["SUPPORT_TICKET_ATTACHMENT_TOO_MANY", "attachmentTooMany"],
  ["SUPPORT_TICKET_ATTACHMENT_INVALID", "attachmentInvalid"],
  ["SUPPORT_TICKET_ATTACHMENT_BOUND", "attachmentBound"],
  ["SUPPORT_TICKET_ATTACHMENT_QUOTA", "attachmentQuota"],
  ["SUPPORT_TICKET_ATTACHMENT_UNAVAILABLE", "attachmentUnavailable"],
]);

/** 出这些错说明界面上的工单已经过时（被关了、满了、不见了）：要重新取这张工单 */
const STALE_THREAD_REASONS: ReadonlySet<string> = new Set([
  "SUPPORT_TICKET_CLOSED",
  "SUPPORT_TICKET_NOT_CLOSED",
  "SUPPORT_TICKET_FULL",
  "SUPPORT_TICKET_NOT_FOUND",
]);

/** 出这些错说明分类、未关闭数或禁用状态已经变了：要重新取概况 */
const STALE_SUMMARY_REASONS: ReadonlySet<string> = new Set([
  "SUPPORT_TICKET_CATEGORY_INVALID",
  "SUPPORT_TICKET_TOO_MANY_OPEN",
  "SUPPORT_TICKET_BANNED",
  "SUPPORT_TICKET_TEMP_BANNED",
]);

export interface TicketErrorContext {
  /** 未关闭工单的上限（概况里有就带上，提示里写出来） */
  maxOpen?: number;
  /** 界面语言（用于格式化金额、临时禁用时间） */
  locale?: string;
}

function reasonOf(error: unknown): string | undefined {
  return isRelayError(error) ? error.reason : undefined;
}

function positiveNumber(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function nonNegativeNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function formattedDateTimeIfValid(
  value: unknown,
  locale?: string,
): string | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  if (Number.isNaN(Date.parse(value))) return undefined;
  return formatDateTime(value, locale);
}

/** 禁用/临时禁用横幅文案 */
export function ticketBanMessage(
  t: TFunction,
  ban: NonNullable<TicketBanState>,
  locale?: string,
): string {
  if (ban.kind === "permanent") {
    return t(`${T}.ban.permanent`);
  }
  const until = formattedDateTimeIfValid(ban.until, locale);
  return until
    ? t(`${T}.ban.temporary`, { until })
    : t(`${T}.ban.temporaryPlain`);
}

/** 工单接口的错误 → 给用户看的一句话 */
export function ticketErrorMessage(
  t: TFunction,
  error: unknown,
  context: TicketErrorContext = {},
): string {
  const reason = reasonOf(error);
  const metadata = isRelayError(error) ? error.metadata : undefined;
  switch (reason) {
    case "SUPPORT_TICKET_TITLE_TOO_LONG":
      return t(`${T}.errors.titleTooLong`, {
        max: positiveNumber(metadata?.max) ?? TICKET_TITLE_MAX,
      });
    case "SUPPORT_TICKET_BODY_TOO_LONG":
      return t(`${T}.errors.bodyTooLong`, {
        max: positiveNumber(metadata?.max) ?? TICKET_BODY_MAX,
      });
    case "SUPPORT_TICKET_TOO_MANY_OPEN": {
      const max =
        positiveNumber(context.maxOpen) ?? positiveNumber(metadata?.max);
      return max
        ? t(`${T}.errors.tooManyOpen`, { max })
        : t(`${T}.errors.tooManyOpenPlain`);
    }
    case "SUPPORT_TICKET_TOO_MANY_PENDING": {
      const max = positiveNumber(metadata?.max);
      return max
        ? t(`${T}.errors.tooManyPending`, { max })
        : t(`${T}.errors.tooManyPendingPlain`);
    }
    case "SUPPORT_TICKET_TEMP_BANNED": {
      const until = formattedDateTimeIfValid(
        metadata?.temp_banned_until,
        context.locale,
      );
      return until
        ? t(`${T}.errors.tempBanned`, { until })
        : t(`${T}.errors.tempBannedPlain`);
    }
    case "SUPPORT_TICKET_ACCOUNT_TOO_NEW": {
      const days = positiveNumber(metadata?.min_account_age_days);
      return days
        ? t(`${T}.errors.accountTooNew`, { days })
        : t(`${T}.errors.accountTooNewPlain`);
    }
    case "SUPPORT_TICKET_RECHARGE_TOO_LOW": {
      const min = positiveNumber(metadata?.min_total_recharge);
      const current = nonNegativeNumber(metadata?.total_recharged) ?? 0;
      return min
        ? t(`${T}.errors.rechargeTooLow`, {
            min: formatUsd(min, context.locale),
            current: formatUsd(current, context.locale),
          })
        : t(`${T}.errors.rechargeTooLowPlain`);
    }
    case "SUPPORT_TICKET_TOO_FAST": {
      const wait = isRelayError(error)
        ? (positiveNumber(error.retryAfter) ??
          positiveNumber(metadata?.retry_after))
        : undefined;
      return wait
        ? t(`${T}.errors.tooFastWait`, { wait: formatWait(t, wait) })
        : t(`${T}.errors.tooFast`);
    }
    default: {
      const key = reason ? REASON_KEYS.get(reason) : undefined;
      return key ? t(`${T}.errors.${key}`) : relayErrorMessage(t, error);
    }
  }
}

export function threadIsStale(error: unknown): boolean {
  const reason = reasonOf(error);
  return reason !== undefined && STALE_THREAD_REASONS.has(reason);
}

export function summaryIsStale(error: unknown): boolean {
  const reason = reasonOf(error);
  return reason !== undefined && STALE_SUMMARY_REASONS.has(reason);
}

/** 命中 SUPPORT_TICKET_TOO_FAST 时提取服务端要求等待的秒数（无则 null） */
export function ticketTooFastRetrySeconds(error: unknown): number | null {
  if (!isRelayError(error) || error.reason !== "SUPPORT_TICKET_TOO_FAST") {
    return null;
  }
  return (
    positiveNumber(error.retryAfter) ??
    positiveNumber(error.metadata?.retry_after) ??
    null
  );
}

// ── 多久以前 ──────────────────────────────────────────────────────────────

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** 一周以内写「多久以前」，再早的写日期 */
const RELATIVE_LIMIT_MS = 7 * DAY_MS;

function relativeFormat(locale: string): Intl.RelativeTimeFormat {
  try {
    return new Intl.RelativeTimeFormat(locale, { numeric: "always" });
  } catch {
    // 认不出的语言代码：按系统语言
    return new Intl.RelativeTimeFormat(undefined, { numeric: "always" });
  }
}

/** 最后更新：一分钟内「刚刚」，一周内「N 分钟 / 小时 / 天前」，再早写月日时分；认不出的原样返回 */
export function relativeTime(
  t: TFunction,
  value: string,
  locale: string,
  now: number = Date.now(),
): string {
  const time = Date.parse(value);
  if (Number.isNaN(time)) return value;
  const elapsed = now - time;
  // 本机时钟比网关慢时会是负数：也算「刚刚」
  if (elapsed < MINUTE_MS) return t(`${T}.time.justNow`);
  if (elapsed >= RELATIVE_LIMIT_MS) return formatDateTime(value, locale);
  const [amount, unit]: [number, Intl.RelativeTimeFormatUnit] =
    elapsed < HOUR_MS
      ? [Math.floor(elapsed / MINUTE_MS), "minute"]
      : elapsed < DAY_MS
        ? [Math.floor(elapsed / HOUR_MS), "hour"]
        : [Math.floor(elapsed / DAY_MS), "day"];
  return relativeFormat(locale).format(-amount, unit);
}
