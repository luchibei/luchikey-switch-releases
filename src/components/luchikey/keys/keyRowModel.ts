/**
 * Key 列表一行要显示的东西（纯函数，不碰 React）：状态药丸的语气、卡面颜色、分组一栏、
 * 有效期、「用于…」里不能点的原因，以及额度条显示哪一项、什么语气。
 */
import type { TFunction } from "i18next";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  clampPercent,
  keyToneForPlatform,
  type KeyTone,
  type StatusTone,
} from "@/components/luchikey/kit";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import { formatDateTime } from "@/lib/luchikey/format";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import {
  isKnownKeyStatus,
  keyGroups,
  normalizeKeyStatus,
  type ToolSupport,
} from "@/lib/luchikey/keyTools";
import { formatExpiryDisplay } from "./expiryModel";
import { formatGroupRateLabel } from "./groupLabel";

/** 分组之间、分组名和倍率之间的分隔 */
const GROUP_SEPARATOR = " / ";
const PART_SEPARATOR = " · ";

/** 用到这一档就提醒（80% 起提醒，到 100% 算用完） */
const WARN_PERCENT = 80;
const FULL_PERCENT = 100;

type KeyGroupFields = Pick<RelayApiKey, "groupId" | "groupIds" | "group">;
type KeyLimitFields = Pick<
  RelayApiKey,
  | "quota"
  | "quotaUsed"
  | "rateLimit5h"
  | "usage5h"
  | "reset5hAt"
  | "rateLimit1d"
  | "usage1d"
  | "reset1dAt"
  | "rateLimit7d"
  | "usage7d"
  | "reset7dAt"
>;

/** 状态药丸的语气：额度用完单独一档（橙）、停用是灰，过期和认不出的状态按提醒（琥珀） */
export function keyStatusPillTone(status: string): StatusTone {
  switch (normalizeKeyStatus(status)) {
    case "active":
      return "ok";
    case "inactive":
      return "off";
    case "quota_exhausted":
      return "exhausted";
    default:
      return "warn";
  }
}

/** 状态文字：认得的状态有专门的说法，其余照网关原样显示 */
export function keyStatusText(t: TFunction, status: string): string {
  const normalized = normalizeKeyStatus(status);
  return isKnownKeyStatus(normalized)
    ? t(`luchikey.keys.status.${normalized}`)
    : t("luchikey.keys.status.unknown", { status });
}

/** 使用预构建的分组 Map O(K) 解析 Key 所在的分组，避免每行重复建 Map */
export function resolveKeyGroupsById(
  key: KeyGroupFields,
  groupsById: ReadonlyMap<number, RelayGroup>,
): RelayGroup[] {
  const ids =
    key.groupIds && key.groupIds.length > 0
      ? key.groupIds
      : key.groupId != null
        ? [key.groupId]
        : [];
  const resolved: RelayGroup[] = [];
  for (const id of ids) {
    const group =
      groupsById.get(id) ?? (key.group?.id === id ? key.group : null);
    if (group !== null) resolved.push(group);
  }
  return resolved;
}

/** 卡面颜色：所在分组都是同一个平台时按平台取；混合平台、没有分组时用默认的藏青 */
export function keyCardTone(
  key: KeyGroupFields,
  groups: readonly RelayGroup[],
): KeyTone {
  const platforms = Array.from(
    new Set(keyGroups(key, groups).map((group) => group.platform)),
  );
  return platforms.length === 1 ? keyToneForPlatform(platforms[0]) : "default";
}

/** 分组一栏：「分组名 · 倍率」，多个分组用斜线隔开（含个人倍率覆写） */
export function keyGroupText(
  t: TFunction,
  key: KeyGroupFields,
  groups: readonly RelayGroup[],
  groupRates?: RelayGroupRates,
  locale = "zh",
): string {
  const resolved = keyGroups(key, groups);
  if (resolved.length === 0) return t("luchikey.keys.noGroup");
  return resolved
    .map((group) =>
      [
        formatLocalizedGroupName(group, locale),
        formatGroupRateLabel(t, group, groupRates),
      ].join(PART_SEPARATOR),
    )
    .join(GROUP_SEPARATOR);
}

const EXPIRING_SOON_MS = 7 * 86_400_000;
const QUOTA_NEAR_LIMIT_PERCENT = 95;

export interface KeyRiskSignals {
  /** 距离过期剩余天数（0 表示 24 小时内，1..7 表示 7 天内）；否则为 null */
  expiringSoonDays: number | null;
  /** 总额度已用达到 >=95% 且未用满时返回显示百分比，否则为 null */
  quotaNearLimitPercent: number | null;
  /** Key 曾绑定分组，但该分组已不在可用分组列表中 */
  groupRemoved: boolean;
}

export function keyRiskSignals(
  key: Pick<
    RelayApiKey,
    | "status"
    | "expiresAt"
    | "quota"
    | "quotaUsed"
    | "groupId"
    | "groupIds"
    | "group"
  >,
  allGroups: readonly RelayGroup[],
  now = Date.now(),
): KeyRiskSignals {
  let expiringSoonDays: number | null = null;
  if (key.status === "active" && key.expiresAt) {
    const expiresAtMs = Date.parse(key.expiresAt);
    if (Number.isFinite(expiresAtMs)) {
      const remaining = expiresAtMs - now;
      if (remaining > 0 && remaining <= EXPIRING_SOON_MS) {
        expiringSoonDays =
          remaining < 86_400_000 ? 0 : Math.ceil(remaining / 86_400_000);
      }
    }
  }

  let quotaNearLimitPercent: number | null = null;
  if (key.status === "active" && key.quota > 0) {
    const pct = clampPercent((key.quotaUsed / key.quota) * FULL_PERCENT);
    if (pct >= QUOTA_NEAR_LIMIT_PERCENT && pct < FULL_PERCENT) {
      quotaNearLimitPercent = shownPercent(pct);
    }
  }

  const boundIds =
    key.groupIds && key.groupIds.length > 0
      ? key.groupIds
      : key.groupId !== null
        ? [key.groupId]
        : [];
  const groupRemoved =
    allGroups.length > 0 &&
    boundIds.length > 0 &&
    key.group === null &&
    boundIds.every((id) => !allGroups.some((g) => g.id === id));

  return { expiringSoonDays, quotaNearLimitPercent, groupRemoved };
}

/** 卡面右下角的小字：精确到分钟的到期时间 / 已过期，或「长期有效」 */
export function keyExpiryText(
  t: TFunction,
  expiresAt: string | null,
  _locale: string,
  now = Date.now(),
): string {
  const display = expiresAt ? formatExpiryDisplay(expiresAt, now) : null;
  if (!display) return t("luchikey.keys.neverExpires");
  return display.expired
    ? t("luchikey.keyTools.expiry.expiredShort", { datetime: display.short })
    : t("luchikey.keys.expiresOn", { date: display.short });
}

/** 读屏与悬停用的完整到期时间（YYYY/MM/DD HH:mm） */
export function keyExpiryFullText(
  t: TFunction,
  expiresAt: string | null,
  now = Date.now(),
): { text: string; expired: boolean } {
  const display = expiresAt ? formatExpiryDisplay(expiresAt, now) : null;
  if (!display) {
    return { text: t("luchikey.keys.neverExpires"), expired: false };
  }
  return {
    text: display.expired
      ? t("luchikey.keyTools.expiry.expiredShort", { datetime: display.full })
      : t("luchikey.keys.expiresOn", { date: display.full }),
    expired: display.expired,
  };
}

/**
 * 「用于…」菜单里这个工具为什么不能点；能点时返回 null。Key 本身不可用（停用、过期、
 * 额度用完）时三个工具都不能点，原因写 Key 的状态。（不叫 use… ：那是 Hook 的名字）
 */
export function toolBlockedReason(
  t: TFunction,
  item: ToolSupport,
  status: string,
  statusText: string,
): string | null {
  if (status !== "active") {
    return t("luchikey.keys.unsupported.inactive", { status: statusText });
  }
  if (item.supported) return null;
  switch (item.reason) {
    case "noGroup":
      return t("luchikey.keys.unsupported.noGroup");
    case "claudeOnly":
      return t("luchikey.keys.unsupported.claudeOnly");
    case "dispatchOff":
      return t("luchikey.keys.unsupported.dispatchOff");
    case "platform":
      return t("luchikey.keys.unsupported.platform", {
        app: APP_DISPLAY_NAME[item.app],
      });
  }
}

export type KeyLimitKind = "fiveHour" | "daily" | "weekly" | "quota";

/** 额度条的语气：normal 蓝、warn 琥珀（快用完）、exhausted 橙（用完） */
export type KeyLimitLevel = "normal" | "warn" | "exhausted";

export interface KeyLimitView {
  kind: KeyLimitKind;
  used: number;
  limit: number;
  /** 已用百分比（0–100，没取整） */
  percent: number;
  /** 重置时间：只有 5 小时额度有 */
  resetAt: string | null;
}

/** 这把 Key 设了的各项限额，窗口从短到长：5 小时、每天、7 天、总额度 */
export function keyLimitEntries(key: KeyLimitFields): KeyLimitView[] {
  const entries: ReadonlyArray<Omit<KeyLimitView, "percent">> = [
    {
      kind: "fiveHour",
      used: key.usage5h,
      limit: key.rateLimit5h,
      resetAt: key.reset5hAt,
    },
    {
      kind: "daily",
      used: key.usage1d,
      limit: key.rateLimit1d,
      resetAt: key.reset1dAt ?? null,
    },
    {
      kind: "weekly",
      used: key.usage7d,
      limit: key.rateLimit7d,
      resetAt: key.reset7dAt ?? null,
    },
    { kind: "quota", used: key.quotaUsed, limit: key.quota, resetAt: null },
  ];
  return entries
    .filter((entry) => entry.limit > 0)
    .map((entry) => ({
      ...entry,
      percent: clampPercent((entry.used / entry.limit) * FULL_PERCENT),
    }));
}

/**
 * 额度条显示哪一项：用得最满的那项，条、金额、百分比说的是同一项；一样满时取窗口短的
 * （它先重置，用户最先碰到）。没设任何限额时返回 null。
 */
export function keyLimitView(key: KeyLimitFields): KeyLimitView | null {
  return keyLimitEntries(key).reduce<KeyLimitView | null>(
    (best, entry) =>
      best === null || entry.percent > best.percent ? entry : best,
    null,
  );
}

/**
 * 写在额度条旁边的整数百分比：四舍五入（4.6 / 5 算出来是 91.999…，要写 92），但没真用完时
 * 最多写 99，免得「已用 100%」配着没用完的颜色。
 */
export function shownPercent(percent: number): number {
  if (percent >= FULL_PERCENT) return FULL_PERCENT;
  return Math.min(FULL_PERCENT - 1, Math.round(percent));
}

/**
 * 额度条画多长：按写出来的整数画，读屏报的数（aria-valuenow）和旁边的文字一致（不会写着 99%
 * 报 100%）；写着 0% 但其实用了一点时按实际值画，条上还能露出一个小圆头。
 */
export function quotaBarPercent(percent: number): number {
  const shown = shownPercent(percent);
  return shown === 0 ? percent : shown;
}

/** 网关说额度用完、或者用到 100% 是 exhausted；80% 起是 warn（传 `shownPercent` 的结果） */
export function keyLimitLevel(percent: number, status: string): KeyLimitLevel {
  if (status === "quota_exhausted" || percent >= FULL_PERCENT) {
    return "exhausted";
  }
  return percent >= WARN_PERCENT ? "warn" : "normal";
}

/** 单项限额的语气：总额度看 status === "quota_exhausted" 或 100%；时段只看百分比 */
export function limitEntryLevel(
  entry: Pick<KeyLimitView, "kind" | "percent">,
  status: string,
): KeyLimitLevel {
  const shown = shownPercent(entry.percent);
  if (entry.kind === "quota") {
    return keyLimitLevel(shown, status);
  }
  if (shown >= FULL_PERCENT) return "exhausted";
  return shown >= WARN_PERCENT ? "warn" : "normal";
}

export function canResetQuota(
  key: Pick<RelayApiKey, "quota" | "quotaUsed">,
): boolean {
  return key.quota > 0 && key.quotaUsed > 0;
}

export function canResetRateUsage(
  key: Pick<
    RelayApiKey,
    | "rateLimit5h"
    | "rateLimit1d"
    | "rateLimit7d"
    | "usage5h"
    | "usage1d"
    | "usage7d"
  >,
): boolean {
  return (
    (key.rateLimit5h > 0 || key.rateLimit1d > 0 || key.rateLimit7d > 0) &&
    key.usage5h + key.usage1d + key.usage7d > 0
  );
}

/** 重置时间已过或不到 60 秒写「即将重置」，否则写「{{time}} 重置」 */
export function resetText(
  t: TFunction,
  resetAt: string | null,
  now: number,
  locale: string,
): string | null {
  if (!resetAt) return null;
  const target = Date.parse(resetAt);
  if (Number.isNaN(target)) return null;
  if (target - now < 60_000) {
    return t("luchikey.keyTools.limits.resetSoon");
  }
  return t("luchikey.keys.resetAt", {
    time: formatDateTime(resetAt, locale),
  });
}

const MAX_USD_PRECISE_FORMATTERS = 64;
const usdPreciseFormatters = new Map<string, Intl.NumberFormat>();

function getUsdPreciseFormatter(locale: string): Intl.NumberFormat {
  const existing = usdPreciseFormatters.get(locale);
  if (existing) return existing;
  const formatter = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  });
  if (usdPreciseFormatters.size >= MAX_USD_PRECISE_FORMATTERS) {
    const oldestKey = usdPreciseFormatters.keys().next().value;
    if (oldestKey !== undefined) usdPreciseFormatters.delete(oldestKey);
  }
  usdPreciseFormatters.set(locale, formatter);
  return formatter;
}

/** 4 位小数美元（编辑框已用额度明细用） */
export function formatUsdPrecise(amount: number, locale: string): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  try {
    return getUsdPreciseFormatter(locale).format(safe);
  } catch {
    return `$${safe.toFixed(4)}`;
  }
}
