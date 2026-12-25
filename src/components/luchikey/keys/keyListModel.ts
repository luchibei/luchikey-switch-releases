import type {
  RelayApiKey,
  RelayGroup,
  RelayKeyUsage,
} from "@/lib/api/relayAccount";
import {
  keyGroups,
  maskKey,
  normalizeKeyStatus,
} from "@/lib/luchikey/keyTools";
import { groupSearchHaystack } from "@/lib/luchikey/localizedGroupCopy";

/** Key 达到该数量即显示搜索、筛选、排序工具条（哪怕只有 1-3 把 Key 也能按分组筛选与多选） */
export const KEY_TOOLBAR_MIN_KEYS = 1;
/** Key 多到这个数才给「紧凑列表」 */
export const KEY_DENSE_MIN_KEYS = 8;

/** 状态筛选：全部 / 可用 / 已停用 / 已过期 / 额度用完 */
export const KEY_STATUS_FILTERS = [
  "all",
  "active",
  "inactive",
  "expired",
  "quota_exhausted",
] as const;
export type KeyStatusFilter = (typeof KEY_STATUS_FILTERS)[number];

/** 排序：最近创建 / 最近使用 / 名称 / 今日花费 / 到期时间 / 状态 */
export const KEY_SORT_ORDERS = [
  "created",
  "lastUsed",
  "name",
  "todayCost",
  "expiry",
  "status",
] as const;
export type KeySortOrder = (typeof KEY_SORT_ORDERS)[number];

export interface KeyListFilter {
  query: string;
  status: KeyStatusFilter;
  groupId?: number | null;
}

export const EMPTY_KEY_FILTER: KeyListFilter = {
  query: "",
  status: "all",
  groupId: null,
};

/** 有没有在筛选（搜索框有字、按分组筛选，或者状态不是「全部」） */
export function isFiltering(filter: KeyListFilter): boolean {
  return (
    filter.query.trim() !== "" ||
    filter.status !== "all" ||
    (filter.groupId !== undefined && filter.groupId !== null)
  );
}

/**
 * 这把 Key 实际的状态：到期时间过了、网关还没改成 `expired` 的，按已过期算
 * （和 Key 卡上「已过期」的小标签一致）。
 */
export function effectiveKeyStatus(
  key: Pick<RelayApiKey, "status" | "expiresAt">,
  now: number,
): string {
  const normalized = normalizeKeyStatus(key.status);
  if (normalized === "expired") return normalized;
  const expiresAt = key.expiresAt ? Date.parse(key.expiresAt) : NaN;
  return Number.isFinite(expiresAt) && expiresAt <= now
    ? "expired"
    : normalized;
}

/** 搜索：名称、Key 的末几位（或打码后的样子）、分组名，不分大小写 */
export function keyMatchesQuery(
  key: RelayApiKey,
  query: string,
  groups: readonly RelayGroup[],
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const value = key.key.trim().toLowerCase();
  const groupNames = [
    ...keyGroups(key, groups).map((group) => groupSearchHaystack(group)),
    key.group ? groupSearchHaystack(key.group) : "",
  ];
  return (
    key.name.toLowerCase().includes(needle) ||
    value.endsWith(needle) ||
    maskKey(key.key).toLowerCase().includes(needle) ||
    groupNames.some((name) => name.toLowerCase().includes(needle))
  );
}

/** 每个状态有几把（「全部」是总数；认不出的状态只算进「全部」） */
export function keyStatusCounts(
  keys: readonly RelayApiKey[],
  now: number,
): Record<KeyStatusFilter, number> {
  const counts: Record<KeyStatusFilter, number> = {
    all: keys.length,
    active: 0,
    inactive: 0,
    expired: 0,
    quota_exhausted: 0,
  };
  return keys.reduce((acc, key) => {
    const status = effectiveKeyStatus(key, now);
    // 只认表里自己的键：状态碰巧是 `constructor` 这类原型上的名字时不能算进去
    return status !== "all" && Object.prototype.hasOwnProperty.call(acc, status)
      ? { ...acc, [status]: acc[status as KeyStatusFilter] + 1 }
      : acc;
  }, counts);
}

function keyMatchesGroup(
  key: RelayApiKey,
  groupId: number | null | undefined,
): boolean {
  if (groupId === undefined || groupId === null) return true;
  if (key.groupId === groupId) return true;
  if (key.group?.id === groupId) return true;
  if (key.groupIds && key.groupIds.includes(groupId)) return true;
  return false;
}

export function filterKeys(
  keys: readonly RelayApiKey[],
  filter: KeyListFilter,
  groups: readonly RelayGroup[],
  now: number,
): RelayApiKey[] {
  return keys.filter(
    (key) =>
      (filter.status === "all" ||
        effectiveKeyStatus(key, now) === filter.status) &&
      keyMatchesGroup(key, filter.groupId) &&
      keyMatchesQuery(key, filter.query, groups),
  );
}

/** ISO 时间转毫秒；没有或认不出的是 null（排在最后） */
function timeOf(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 大的在前，没有的排最后 */
function compareDesc(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

/** 小的在前，没有的排最后 */
function compareAsc(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

const STATUS_RANK: Record<string, number> = {
  quota_exhausted: 0,
  expired: 1,
  active: 2,
  inactive: 3,
};

const nameCollator = new Intl.Collator(["zh-Hans-CN", "en"], {
  numeric: true,
  sensitivity: "base",
});

/** 排序（返回新数组，不动原来的）；分不出先后时新建的在前（ID 大的在前）；isPinned 命中者置顶且保持各自相对顺序 */
export function sortKeys(
  keys: readonly RelayApiKey[],
  order: KeySortOrder,
  usageById: ReadonlyMap<number, RelayKeyUsage>,
  isPinned?: (key: RelayApiKey) => boolean,
  now = Date.now(),
): RelayApiKey[] {
  const byCreated = (a: RelayApiKey, b: RelayApiKey) =>
    compareDesc(timeOf(a.createdAt), timeOf(b.createdAt)) || b.id - a.id;
  const compare = (a: RelayApiKey, b: RelayApiKey): number => {
    switch (order) {
      case "lastUsed":
        return (
          compareDesc(timeOf(a.lastUsedAt), timeOf(b.lastUsedAt)) ||
          byCreated(a, b)
        );
      case "name":
        return nameCollator.compare(a.name, b.name) || byCreated(a, b);
      case "todayCost":
        return (
          compareDesc(
            usageById.get(a.id)?.todayActualCost ?? null,
            usageById.get(b.id)?.todayActualCost ?? null,
          ) || byCreated(a, b)
        );
      case "expiry":
        return (
          compareAsc(timeOf(a.expiresAt), timeOf(b.expiresAt)) ||
          byCreated(a, b)
        );
      case "status": {
        const ra = STATUS_RANK[effectiveKeyStatus(a, now)] ?? 4;
        const rb = STATUS_RANK[effectiveKeyStatus(b, now)] ?? 4;
        return ra - rb || byCreated(a, b);
      }
      default:
        return byCreated(a, b);
    }
  };
  const sorted = [...keys].sort(compare);
  if (!isPinned) return sorted;
  const pinned = sorted.filter(isPinned);
  const rest = sorted.filter((key) => !isPinned(key));
  return [...pinned, ...rest];
}
