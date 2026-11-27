import type { RelayApiKey } from "@/lib/api/relayAccount";
import type { KeyDetail, KeyUpdate } from "@/lib/api/relayKeyEdit";

/**
 * 「编辑 Key」表单：输入框里都是文字，保存时换成网关要的值，只发改了的字段。
 * 额度、并发、限速留空就是不限（网关的 0）。
 */
export interface KeyFormValues {
  name: string;
  /** 没选时空串 */
  groupId: string;
  /**
   * 「同时使用其他分组」：除主分组外的那些分组（网关每次请求自动挑）。主分组或这里变了时
   * 连主分组一起发 group_ids（只发 group_id 的话网关会把它们全清掉）。
   */
  extraGroupIds: readonly number[];
  active: boolean;
  quota: string;
  resetQuota: boolean;
  neverExpires: boolean;
  /** 本机日期 `YYYY-MM-DD`；当天 23:59:59 到期 */
  expiryDate: string;
  /** 一行一个 IP 或网段 */
  ipWhitelist: string;
  ipBlacklist: string;
  concurrencyLimit: string;
  rateLimit5h: string;
  rateLimit1d: string;
  rateLimit7d: string;
  resetRateLimitUsage: boolean;
  openaiServiceTier: "default" | "priority" | "ultrafast";
}

export type KeyFormProblem =
  | "needName"
  | "needGroup"
  | "badQuota"
  | "badExpiry"
  | "badConcurrency"
  | "badRateLimit"
  | "badIp";

export const MAX_KEY_NAME_LENGTH = 100;
const MAX_IP_ENTRIES = 100;
const MAX_IP_LENGTH = 64;
/** IPv4 / IPv6，可以带网段（/24） */
const IP_PATTERN = /^[0-9a-fA-F:.]+(\/\d{1,3})?$/;

const pad = (value: number) => String(value).padStart(2, "0");

/** RFC 3339 → 本机日期；认不出时空串 */
export function localDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 本机日期 → 那天 23:59:59（本机时间）的 RFC 3339；不是真实日期时 null */
export function endOfLocalDay(day: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const [year, month, date] = match.slice(1).map(Number);
  const end = new Date(year, month - 1, date, 23, 59, 59);
  const sameDay =
    end.getFullYear() === year &&
    end.getMonth() === month - 1 &&
    end.getDate() === date;
  return sameDay ? end.toISOString() : null;
}

const limitText = (value: number) => (value > 0 ? String(value) : "");

/** 分组按刚取的详情（列表最多是 30 秒前的）；详情里没有分组字段时（老网关）用列表的 */
function currentGroups(
  key: RelayApiKey,
  detail: KeyDetail | null,
): { groupId: number | null; groupIds: readonly number[] } {
  if (detail?.groupIds && detail.groupIds.length > 0) {
    return { groupId: detail.groupIds[0], groupIds: detail.groupIds };
  }
  if (detail && detail.groupId !== undefined) {
    const groupId = detail.groupId ?? null;
    return { groupId, groupIds: groupId === null ? [] : [groupId] };
  }
  return { groupId: key.groupId, groupIds: key.groupIds ?? [] };
}

export function formValuesFromKey(
  key: RelayApiKey,
  detail: KeyDetail | null,
): KeyFormValues {
  const groups = currentGroups(key, detail);
  const rawTier =
    detail?.openaiDefaultServiceTier ?? key.openaiDefaultServiceTier;
  const rawFast = detail?.openaiDefaultFastMode ?? key.openaiDefaultFastMode;
  const openaiServiceTier: "default" | "priority" | "ultrafast" =
    rawTier === "priority" || rawTier === "ultrafast" || rawTier === "default"
      ? rawTier
      : rawFast
        ? "priority"
        : "default";
  return {
    name: key.name,
    groupId: groups.groupId === null ? "" : String(groups.groupId),
    extraGroupIds: groups.groupIds.filter((id) => id !== groups.groupId),
    active: key.status === "active",
    quota: limitText(key.quota),
    resetQuota: false,
    neverExpires: !key.expiresAt,
    expiryDate: localDate(key.expiresAt),
    ipWhitelist: (detail?.ipWhitelist ?? []).join("\n"),
    ipBlacklist: (detail?.ipBlacklist ?? []).join("\n"),
    concurrencyLimit: limitText(detail?.concurrencyLimit ?? 0),
    rateLimit5h: limitText(key.rateLimit5h),
    rateLimit1d: limitText(key.rateLimit1d),
    rateLimit7d: limitText(key.rateLimit7d),
    resetRateLimitUsage: false,
    openaiServiceTier,
  };
}

const STRICT_INT_RE = /^\d+$/;
const STRICT_DECIMAL_RE = /^\d+(?:\.\d+)?$/;

/** 留空 = 0（不限）；不是合法的非负数字（拒绝 0x/1e/+/- 等写法）时 null */
function limitValue(raw: string, integer = false): number | null {
  const text = raw.trim();
  if (!text) return 0;
  if (!(integer ? STRICT_INT_RE : STRICT_DECIMAL_RE).test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return null;
  if (integer && !Number.isInteger(value)) return null;
  return value;
}

/** 一行一个；去掉空行和重复；有一行不像 IP 时 null */
function ipList(raw: string): string[] | null {
  const entries = [
    ...new Set(
      raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
  const valid =
    entries.length <= MAX_IP_ENTRIES &&
    entries.every(
      (entry) => entry.length <= MAX_IP_LENGTH && IP_PATTERN.test(entry),
    );
  return valid ? entries : null;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

/** 两组分组是不是同一些（不看顺序） */
const sameSet = (a: readonly number[], b: readonly number[]) => {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((id) => right.has(id));
};

/** 分组变了没有：主分组换了，或其余分组不是原来那些（不看顺序） */
export function groupsChanged(
  initial: Pick<KeyFormValues, "groupId" | "extraGroupIds">,
  values: Pick<KeyFormValues, "groupId" | "extraGroupIds">,
): boolean {
  return (
    values.groupId !== initial.groupId ||
    !sameSet(values.extraGroupIds, initial.extraGroupIds)
  );
}

type Diff = { update: KeyUpdate } | { problem: KeyFormProblem };

/**
 * 表单 → 要发给网关的改动（只含改了的字段）；有不对的输入时回第一个问题。
 * 什么都没改时 `update` 是空对象。
 */
export function keyUpdateFromForm(
  initial: KeyFormValues,
  values: KeyFormValues,
): Diff {
  const name = values.name.trim();
  if (!name) return { problem: "needName" };
  if (!values.groupId) return { problem: "needGroup" };
  const quota = limitValue(values.quota);
  if (quota === null) return { problem: "badQuota" };
  const expiresAt = values.neverExpires
    ? null
    : endOfLocalDay(values.expiryDate);
  if (!values.neverExpires && expiresAt === null) {
    return { problem: "badExpiry" };
  }
  const concurrency = limitValue(values.concurrencyLimit, true);
  if (concurrency === null) return { problem: "badConcurrency" };
  const limits = [values.rateLimit5h, values.rateLimit1d, values.rateLimit7d];
  const [rate5h, rate1d, rate7d] = limits.map((raw) => limitValue(raw));
  if (rate5h === null || rate1d === null || rate7d === null) {
    return { problem: "badRateLimit" };
  }
  const whitelist = ipList(values.ipWhitelist);
  const blacklist = ipList(values.ipBlacklist);
  if (whitelist === null || blacklist === null) return { problem: "badIp" };

  const before = {
    quota: limitValue(initial.quota) ?? 0,
    concurrency: limitValue(initial.concurrencyLimit, true) ?? 0,
    rate5h: limitValue(initial.rateLimit5h) ?? 0,
    rate1d: limitValue(initial.rateLimit1d) ?? 0,
    rate7d: limitValue(initial.rateLimit7d) ?? 0,
    whitelist: ipList(initial.ipWhitelist) ?? [],
    blacklist: ipList(initial.ipBlacklist) ?? [],
  };
  const expiryChanged =
    values.neverExpires !== initial.neverExpires ||
    (!values.neverExpires && values.expiryDate !== initial.expiryDate);
  const groupId = Number(values.groupId);
  const groupIds = [
    ...new Set([
      groupId,
      ...values.extraGroupIds.filter((id) => id !== groupId),
    ]),
  ];
  const changed = groupsChanged(initial, values);

  const update: KeyUpdate = {
    ...(name !== initial.name.trim() && { name }),
    // 和网页控制台一样：主分组排第一（网关要求），其余分组跟在后面
    ...(changed && { groupId, groupIds }),
    ...(values.active !== initial.active && {
      status: values.active ? "active" : "inactive",
    }),
    ...(quota !== before.quota && { quota }),
    ...(values.resetQuota && { resetQuota: true }),
    ...(expiryChanged && { expiresAt }),
    ...(!sameList(whitelist, before.whitelist) && { ipWhitelist: whitelist }),
    ...(!sameList(blacklist, before.blacklist) && { ipBlacklist: blacklist }),
    ...(concurrency !== before.concurrency && {
      concurrencyLimit: concurrency,
    }),
    ...(rate5h !== before.rate5h && { rateLimit5h: rate5h }),
    ...(rate1d !== before.rate1d && { rateLimit1d: rate1d }),
    ...(rate7d !== before.rate7d && { rateLimit7d: rate7d }),
    ...(values.resetRateLimitUsage && { resetRateLimitUsage: true }),
    ...(values.openaiServiceTier !== initial.openaiServiceTier && {
      openaiDefaultServiceTier: values.openaiServiceTier,
      openaiDefaultFastMode: values.openaiServiceTier !== "default",
    }),
  };
  return { update };
}
