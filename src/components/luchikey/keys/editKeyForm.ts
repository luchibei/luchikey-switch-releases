import type { RelayApiKey } from "@/lib/api/relayAccount";
import {
  keyAllowedModels,
  normalizeAllowedModels,
  validateAllowedModels,
  type KeyDetail,
  type KeyUpdate,
} from "@/lib/api/relayKeyEdit";
import { fromLocalInput, toLocalInput } from "./expiryModel";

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
  neverExpires: boolean;
  /** 本机日期时间 `YYYY-MM-DDTHH:mm` */
  expiryAt: string;
  /** 一行一个 IP 或网段 */
  ipWhitelist: string;
  ipBlacklist: string;
  concurrencyLimit: string;
  rateLimit5h: string;
  rateLimit1d: string;
  rateLimit7d: string;
  /** 允许调用的模型白名单；空列表表示不限制 */
  allowedModels?: readonly string[];
}

export type KeyFormProblem =
  | "needName"
  | "needGroup"
  | "badQuota"
  | "badExpiry"
  | "badConcurrency"
  | "badRateLimit"
  | "badIp"
  | "badAllowedModelsCount"
  | "badAllowedModelLength"
  | "badAllowedModelChars";

export const MAX_KEY_NAME_LENGTH = 100;
export const MAX_CONCURRENCY_LIMIT = 1_000_000;
export const MAX_QUOTA_USD = 1_000_000;
const MAX_IP_ENTRIES = 100;
const MAX_IP_LENGTH = 64;
const IPV4_PART_RE = /^(?:0|[1-9]\d{0,2})$/;
const IPV6_HEX_RE = /^[0-9a-fA-F]{1,4}$/;
const IPV6_CHARS_RE = /^[0-9a-fA-F:.]+$/;

function isValidIpv4(addr: string): boolean {
  const parts = addr.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => IPV4_PART_RE.test(part) && Number(part) <= 255);
}

function isValidIpv6(addr: string): boolean {
  // 禁止 zone id（%eth0）及方括号/空白等非标准字符
  if (!addr || !IPV6_CHARS_RE.test(addr)) return false;

  const dbl = addr.indexOf("::");
  if (dbl !== -1) {
    if (addr.indexOf("::", dbl + 2) !== -1) return false;
    const left = addr.slice(0, dbl);
    const right = addr.slice(dbl + 2);
    const leftGroups = left === "" ? [] : left.split(":");
    const rightGroups = right === "" ? [] : right.split(":");

    if (
      rightGroups.length > 0 &&
      rightGroups[rightGroups.length - 1].includes(".")
    ) {
      const last = rightGroups.pop()!;
      if (!isValidIpv4(last)) return false;
      return (
        leftGroups.length + rightGroups.length < 6 &&
        leftGroups.every((g) => IPV6_HEX_RE.test(g)) &&
        rightGroups.every((g) => IPV6_HEX_RE.test(g))
      );
    }

    return (
      leftGroups.length + rightGroups.length < 8 &&
      leftGroups.every((g) => IPV6_HEX_RE.test(g)) &&
      rightGroups.every((g) => IPV6_HEX_RE.test(g))
    );
  }

  const groups = addr.split(":");
  if (groups.length > 0 && groups[groups.length - 1].includes(".")) {
    const last = groups.pop()!;
    if (!isValidIpv4(last)) return false;
    return groups.length === 6 && groups.every((g) => IPV6_HEX_RE.test(g));
  }

  return groups.length === 8 && groups.every((g) => IPV6_HEX_RE.test(g));
}

/**
 * 与后端 `src-tauri/src/relay_account/key_rules.rs` 严格一致的 IP / CIDR 校验：
 * - IPv4：禁止前导零，每段 0..255
 * - IPv6：禁止 zone id，支持压缩零与 IPv4 映射尾段
 * - CIDR：纯数字掩码，IPv4 为 0..32，IPv6 为 0..128
 */
export function isValidIpOrCidr(rule: string): boolean {
  const slash = rule.indexOf("/");
  if (slash === -1) {
    return isValidIpv4(rule) || isValidIpv6(rule);
  }
  const addr = rule.slice(0, slash);
  const prefix = rule.slice(slash + 1);
  if (!/^\d+$/.test(prefix)) return false;

  const maxBits = isValidIpv4(addr) ? 32 : isValidIpv6(addr) ? 128 : null;
  if (maxBits === null) return false;

  const bits = Number(prefix);
  return Number.isSafeInteger(bits) && bits >= 0 && bits <= maxBits;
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
  const expiryAt = toLocalInput(key.expiresAt);
  return {
    name: key.name,
    groupId: groups.groupId === null ? "" : String(groups.groupId),
    extraGroupIds: groups.groupIds.filter((id) => id !== groups.groupId),
    active: key.status === "active",
    quota: limitText(key.quota),
    neverExpires: !expiryAt,
    expiryAt,
    ipWhitelist: (detail?.ipWhitelist ?? []).join("\n"),
    ipBlacklist: (detail?.ipBlacklist ?? []).join("\n"),
    concurrencyLimit: limitText(detail?.concurrencyLimit ?? 0),
    rateLimit5h: limitText(key.rateLimit5h),
    rateLimit1d: limitText(key.rateLimit1d),
    rateLimit7d: limitText(key.rateLimit7d),
    allowedModels: detail?.allowedModels ?? keyAllowedModels(key),
  };
}

/** 任一时段限额已用 ≥80% 时返回 true（编辑框自动展开「更多设置」） */
export function hasAnyWindowAtWarn(
  key: Pick<
    RelayApiKey,
    | "rateLimit5h"
    | "usage5h"
    | "rateLimit1d"
    | "usage1d"
    | "rateLimit7d"
    | "usage7d"
  >,
): boolean {
  const pairs: ReadonlyArray<readonly [number, number]> = [
    [key.usage5h, key.rateLimit5h],
    [key.usage1d, key.rateLimit1d],
    [key.usage7d, key.rateLimit7d],
  ];
  return pairs.some(([used, limit]) => limit > 0 && (used / limit) * 100 >= 80);
}

const STRICT_INT_RE = /^\d+$/;
const STRICT_DECIMAL_RE = /^\d+(?:\.\d+)?$/;

/** 留空 = 0（不限）；不是合法的非负数字或超出上限（拒绝 0x/1e/+/- 等写法）时 null */
export function limitValue(raw: string, integer = false): number | null {
  const text = raw.trim();
  if (!text) return 0;
  if (!(integer ? STRICT_INT_RE : STRICT_DECIMAL_RE).test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return null;
  const max = integer ? MAX_CONCURRENCY_LIMIT : MAX_QUOTA_USD;
  if (value > max) return null;
  if (integer && !Number.isInteger(value)) return null;
  return value;
}

/** 一行一个；去掉空行和重复；有一行不像 IP 时 null */
export function ipList(raw: string): string[] | null {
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
      (entry) => entry.length <= MAX_IP_LENGTH && isValidIpOrCidr(entry),
    );
  return valid ? entries : null;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

/** 两组分组是不是同一些（不看顺序） */
const sameSet = <T>(a: readonly T[], b: readonly T[]) => {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((item) => right.has(item));
};

const normalizeModels = (models: readonly string[] | undefined): string[] =>
  normalizeAllowedModels(models);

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

type Diff = { update: KeyUpdate } | { problem: KeyFormProblem; model?: string };

/**
 * 表单 → 要发给网关的改动（只含改了的字段）；有不对的输入时回第一个问题。
 * 什么都没改时 `update` 是空对象。
 */
export function keyUpdateFromForm(
  initial: KeyFormValues,
  values: KeyFormValues,
  now = Date.now(),
): Diff {
  const name = values.name.trim();
  if (!name) return { problem: "needName" };
  if (!values.groupId) return { problem: "needGroup" };
  const quota = limitValue(values.quota);
  if (quota === null) return { problem: "badQuota" };
  const expiryChanged =
    values.neverExpires !== initial.neverExpires ||
    (!values.neverExpires && values.expiryAt !== initial.expiryAt);
  const expiresAt = values.neverExpires
    ? null
    : fromLocalInput(values.expiryAt);
  if (
    !values.neverExpires &&
    expiryChanged &&
    (expiresAt === null || Date.parse(expiresAt) <= now)
  ) {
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
  const groupId = Number(values.groupId);
  const groupIds = [
    ...new Set([
      groupId,
      ...values.extraGroupIds.filter((id) => id !== groupId),
    ]),
  ];
  const changed = groupsChanged(initial, values);

  const beforeModels = normalizeModels(initial.allowedModels);
  const nextModels = normalizeModels(values.allowedModels);
  const modelsErr = !sameSet(nextModels, beforeModels)
    ? validateAllowedModels(nextModels)
    : null;
  if (modelsErr) {
    return {
      problem:
        modelsErr.kind === "tooMany"
          ? "badAllowedModelsCount"
          : modelsErr.kind === "tooLong"
            ? "badAllowedModelLength"
            : "badAllowedModelChars",
      ...(modelsErr.kind !== "tooMany" && { model: modelsErr.model }),
    };
  }

  const update: KeyUpdate = {
    ...(name !== initial.name.trim() && { name }),
    // 和网页控制台一样：主分组排第一（网关要求），其余分组跟在后面
    ...(changed && { groupId, groupIds }),
    ...(values.active !== initial.active && {
      status: values.active ? "active" : "inactive",
    }),
    ...(quota !== before.quota && { quota }),
    ...(expiryChanged && { expiresAt }),
    ...(!sameList(whitelist, before.whitelist) && { ipWhitelist: whitelist }),
    ...(!sameList(blacklist, before.blacklist) && { ipBlacklist: blacklist }),
    ...(concurrency !== before.concurrency && {
      concurrencyLimit: concurrency,
    }),
    ...(rate5h !== before.rate5h && { rateLimit5h: rate5h }),
    ...(rate1d !== before.rate1d && { rateLimit1d: rate1d }),
    ...(rate7d !== before.rate7d && { rateLimit7d: rate7d }),
    ...(!sameSet(nextModels, beforeModels) && { allowedModels: nextModels }),
  };
  return { update };
}
