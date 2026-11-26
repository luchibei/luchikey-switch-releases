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
import { formatDate } from "@/lib/luchikey/format";
import {
  isKnownKeyStatus,
  keyGroups,
  type ToolSupport,
} from "@/lib/luchikey/keyTools";
import { formatGroupRateLabel } from "./groupLabel";

/** 分组之间、分组名和倍率之间的分隔 */
const GROUP_SEPARATOR = " / ";
const PART_SEPARATOR = " · ";

/** 用到这一档就提醒（和改版前的额度条一样是 90%），到 100% 算用完 */
const WARN_PERCENT = 90;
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
  | "rateLimit7d"
  | "usage7d"
>;

/** 状态药丸的语气：额度用完单独一档（橙）、停用是灰，过期和认不出的状态按提醒（琥珀） */
export function keyStatusPillTone(status: string): StatusTone {
  switch (status) {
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
  return isKnownKeyStatus(status)
    ? t(`luchikey.keys.status.${status}`)
    : t("luchikey.keys.status.unknown", { status });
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
): string {
  const resolved = keyGroups(key, groups);
  if (resolved.length === 0) return t("luchikey.keys.noGroup");
  return resolved
    .map((group) =>
      [group.name, formatGroupRateLabel(t, group, groupRates)].join(
        PART_SEPARATOR,
      ),
    )
    .join(GROUP_SEPARATOR);
}

/** 卡面右下角的小字：到期日，或「长期有效」 */
export function keyExpiryText(
  t: TFunction,
  expiresAt: string | null,
  locale: string,
): string {
  return expiresAt
    ? t("luchikey.keys.expiresOn", { date: formatDate(expiresAt, locale) })
    : t("luchikey.keys.neverExpires");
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
function limitEntries(key: KeyLimitFields): KeyLimitView[] {
  const entries: ReadonlyArray<Omit<KeyLimitView, "percent">> = [
    {
      kind: "fiveHour",
      used: key.usage5h,
      limit: key.rateLimit5h,
      resetAt: key.reset5hAt,
    },
    { kind: "daily", used: key.usage1d, limit: key.rateLimit1d, resetAt: null },
    {
      kind: "weekly",
      used: key.usage7d,
      limit: key.rateLimit7d,
      resetAt: null,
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
  return limitEntries(key).reduce<KeyLimitView | null>(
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

/** 网关说额度用完、或者用到 100% 是 exhausted；90% 起是 warn（传 `shownPercent` 的结果） */
export function keyLimitLevel(percent: number, status: string): KeyLimitLevel {
  if (status === "quota_exhausted" || percent >= FULL_PERCENT) {
    return "exhausted";
  }
  return percent >= WARN_PERCENT ? "warn" : "normal";
}
