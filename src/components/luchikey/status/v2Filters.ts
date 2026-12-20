import {
  EMPTY_V2_FILTERS,
  v2FilterQuery,
  type V2DimensionsData,
  type V2Filters,
} from "@/lib/api/relayStatus";
import { joinFilterValues } from "@/lib/api/relayStatusV2";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { modelDisplayName } from "./statusFormat";

/**
 * V2 平台 / 分组 / 模型筛选的纯函数：查询参数、级联、软裁剪、长度上限、选项文字。
 * 网关把每个维度按英文逗号拆开，应用的 Rust 白名单限每个维度最多 1024 字。
 */

export { EMPTY_V2_FILTERS, joinFilterValues, v2FilterQuery, type V2Filters };

/** Rust 白名单的单个维度上限（endpoints.rs MAX_MONITOR_MULTI_FILTER_CHARS） */
export const MAX_FILTER_CHARS = 1024;

type Translate = (key: string, options?: Record<string, unknown>) => string;

export type V2FilterDimension = "platforms" | "groupIds" | "models";

export interface V2FilterOption {
  /** 勾选时放进筛选的值（分组是 id 的字符串） */
  value: string;
  label: string;
  /** 不能勾（含逗号的模型名） */
  disabledReason?: "comma";
}

export function hasV2Filters(filters: V2Filters): boolean {
  return (
    filters.platforms.length > 0 ||
    filters.groupIds.length > 0 ||
    filters.models.length > 0
  );
}

/** 再加上 `candidate` 后这个维度会不会超过上限 */
export function exceedsFilterLimit(
  values: readonly (string | number)[],
  candidate: string | number,
): boolean {
  return joinFilterValues([...values, candidate]).length > MAX_FILTER_CHARS;
}

/** 模型名含英文逗号时网关会拆开，没法单独筛 */
export function modelSelectable(value: string): boolean {
  return !value.includes(",");
}

function inPlatforms(
  platform: string | null,
  platforms: readonly string[],
): boolean {
  return platforms.length === 0 || !platform || platforms.includes(platform);
}

/** 选了平台时只列出属于这些平台（或没标平台）的分组 */
export function visibleGroups(
  dims: V2DimensionsData,
  platforms: readonly string[],
): V2DimensionsData["groups"] {
  return dims.groups.filter((g) => inPlatforms(g.platform, platforms));
}

export function visibleModels(
  dims: V2DimensionsData,
  platforms: readonly string[],
): V2DimensionsData["models"] {
  return dims.models.filter((m) => inPlatforms(m.platform, platforms));
}

/**
 * 软裁剪：已选但不在当前目录或级联范围内的平台、分组、模型去掉。对应目录为空（还没到或没有）时不裁剪，
 * 免得范围切换的瞬间把筛选清空（同网页 ChannelStatusV2View L659-680）。
 */
export function pruneFilters(
  filters: V2Filters,
  dims: V2DimensionsData | undefined,
): V2Filters {
  if (!dims) return filters;
  const platforms =
    dims.platforms.length === 0
      ? filters.platforms
      : filters.platforms.filter((p) =>
          dims.platforms.some((item) => item.value === p),
        );
  const groups = visibleGroups(dims, platforms);
  const models = visibleModels(dims, platforms);
  const groupIds =
    dims.groups.length === 0
      ? filters.groupIds
      : filters.groupIds.filter((id) => groups.some((g) => g.id === id));
  const modelValues =
    dims.models.length === 0
      ? filters.models
      : filters.models.filter((v) => models.some((m) => m.value === v));
  const unchanged =
    platforms.length === filters.platforms.length &&
    groupIds.length === filters.groupIds.length &&
    modelValues.length === filters.models.length;
  return unchanged
    ? filters
    : { platforms, groupIds, models: modelValues };
}

function platformPrefix(t: Translate, platform: string | null): string {
  return platform ? `${formatPlatformName(platform, t)} / ` : "";
}

export function platformOptions(
  t: Translate,
  dims: V2DimensionsData,
): V2FilterOption[] {
  return dims.platforms.map((p) => ({
    value: p.value,
    label: formatPlatformName(p.value, t),
  }));
}

export function groupOptions(
  t: Translate,
  dims: V2DimensionsData,
  platforms: readonly string[],
): V2FilterOption[] {
  return visibleGroups(dims, platforms).map((g) => ({
    value: String(g.id),
    label: `${platformPrefix(t, g.platform)}${g.name || `#${g.id}`}`,
  }));
}

export function modelOptions(
  t: Translate,
  dims: V2DimensionsData,
  platforms: readonly string[],
): V2FilterOption[] {
  return visibleModels(dims, platforms).map((m) => {
    const name =
      m.value === "__other__"
        ? modelDisplayName(t, m.value)
        : m.label || m.value;
    const prefix = platformPrefix(t, m.platform);
    const platformName = m.platform ? formatPlatformName(m.platform, t) : "";
    const label =
      platformName && name.toLowerCase().includes(platformName.toLowerCase())
        ? name
        : `${prefix}${name}`;
    return {
      value: m.value,
      label,
      ...(modelSelectable(m.value) ? {} : { disabledReason: "comma" as const }),
    };
  });
}

/** 已选值在维度里对应的字符串（分组 id 转成字符串，和选项的 value 对齐） */
export function selectedValues(
  filters: V2Filters,
  dimension: V2FilterDimension,
): string[] {
  return dimension === "groupIds"
    ? filters.groupIds.map(String)
    : [...filters[dimension]];
}

/** 把某个维度的字符串值写回筛选（不改原对象） */
export function withDimension(
  filters: V2Filters,
  dimension: V2FilterDimension,
  values: readonly string[],
): V2Filters {
  if (dimension === "groupIds") {
    const ids = values.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    return { ...filters, groupIds: ids };
  }
  return { ...filters, [dimension]: [...values] };
}
