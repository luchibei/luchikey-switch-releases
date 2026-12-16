import type { Profile } from "@/lib/api/relayProfile";

/*
 * 余额不足提醒：按多少美元算「不足」、算出来是「不足」还是「用完」，以及「先不提醒」记在哪。
 * 应用里的提示不跟邮件开关走（和网页的仪表盘横幅、顶栏一致），邮件开关只管邮件。提醒金额按这个顺序取：
 * 1. 站点开了提醒、用户也开着提醒邮件时，和网关发邮件用同一个金额：用户自己设的，没设就用站点默认的；
 *    提醒方式是按累计充值百分比时，和网关一样折成美元。这时账号页能看到、能改这个金额。
 * 2. 否则用站点默认金额：大于 0 就用，不看站点开关（和网页一致）。
 * 3. 都没有时按 1 美元。
 * 账号页关着邮件或站点没开时，说明里显示的「应用里仍会提示的金额」就是 2、3 两步的结果
 * （{@link appWarningThreshold}），和这里算出来的一致。
 */

/** 用户和站点都没设时，余额低于多少美元算不足 */
export const DEFAULT_LOW_BALANCE_USD = 1;
/** 「先不提醒」记在本次运行里（关掉应用再开会重新提醒）；值是关掉时的余额 */
export const LOW_BALANCE_DISMISS_KEY = "luchikey-low-balance-dismissed";
const CENTS = 100;

export type ThresholdSource = "user" | "site" | "default";

export interface LowBalanceThreshold {
  /** 美元 */
  value: number;
  source: ThresholdSource;
}

export interface ThresholdInputs {
  /** 账号资料里的提醒设置；资料还没取到时不给 */
  notify?: Profile["balanceNotify"] | null;
  /** 累计充值（美元），按百分比提醒时用 */
  totalRecharged?: number;
  /** 公开设置 `balance_low_notify_enabled` */
  siteEnabled?: boolean;
  /** 公开设置 `balance_low_notify_threshold` */
  siteThreshold?: number;
}

function positive(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/** 不用用户自己的金额时，应用里按多少美元提示：站点默认金额大于 0 就用它，否则 1 美元 */
export function appWarningThreshold(siteThreshold: number | undefined): number {
  return positive(siteThreshold) ?? DEFAULT_LOW_BALANCE_USD;
}

/**
 * 站点和用户的提醒都开着时，和网关发邮件一样算：用户自己的金额，没设就用站点默认金额；
 * 用户的提醒方式是按累计充值百分比时折成美元。任一开关关着、或算不出正数时为 null。
 */
function notifyThreshold(inputs: ThresholdInputs): LowBalanceThreshold | null {
  const notify = inputs.notify;
  if (!inputs.siteEnabled || !notify?.enabled) return null;
  const own = positive(notify.threshold);
  const picked = own ?? positive(inputs.siteThreshold);
  if (picked === null) return null;
  const source: ThresholdSource = own !== null ? "user" : "site";
  if (notify.thresholdType !== "percentage") return { value: picked, source };
  // 按累计充值的百分比；还没充过值时网关直接把这个数当美元用
  const recharged = positive(inputs.totalRecharged);
  return {
    value: recharged === null ? picked : (recharged * picked) / 100,
    source,
  };
}

/** 现在按多少美元提醒（见文件开头） */
export function resolveLowBalanceThreshold(
  inputs: ThresholdInputs,
): LowBalanceThreshold {
  const fromNotify = notifyThreshold(inputs);
  if (fromNotify !== null) return fromNotify;
  const site = positive(inputs.siteThreshold);
  if (site !== null) return { value: site, source: "site" };
  return { value: DEFAULT_LOW_BALANCE_USD, source: "default" };
}

export type LowBalanceLevel = "low" | "empty";

/** 余额是 0 或欠费：用完了；低于提醒金额：不足；否则不提醒 */
export function lowBalanceLevel(
  balance: number,
  threshold: number,
): LowBalanceLevel | null {
  if (!Number.isFinite(balance)) return null;
  if (balance <= 0) return "empty";
  return balance < threshold ? "low" : null;
}

function toCents(value: number): number {
  return Math.round(value * CENTS);
}

interface DismissRecord {
  userId: number;
  cents: number;
}

function readRecord(): DismissRecord | null {
  try {
    const raw = window.sessionStorage.getItem(LOW_BALANCE_DISMISS_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as DismissRecord).userId === "number" &&
      typeof (parsed as DismissRecord).cents === "number"
    ) {
      return parsed as DismissRecord;
    }
    return null;
  } catch {
    // 存储不可用或内容坏了：当作没关过，照常提醒
    return null;
  }
}

/** 这个账号在这个余额上点过「先不提醒」；余额一变就重新提醒 */
export function isLowBalanceDismissed(
  userId: number,
  balance: number,
): boolean {
  const record = readRecord();
  return (
    record !== null &&
    record.userId === userId &&
    record.cents === toCents(balance)
  );
}

/** 记下「先不提醒」；存不进去时返回 false（只在这次显示里关掉） */
export function dismissLowBalance(userId: number, balance: number): boolean {
  try {
    const record: DismissRecord = { userId, cents: toCents(balance) };
    window.sessionStorage.setItem(
      LOW_BALANCE_DISMISS_KEY,
      JSON.stringify(record),
    );
    return true;
  } catch {
    return false;
  }
}
