/**
 * LuchiKey 版：一把中转站 Key 能接哪些工具、怎么显示。
 *
 * 看 Key 所在分组的平台（规则见 {@link groupTools}）。多分组的 Key 取各分组的并集。
 */
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { keyAllowedModels } from "@/lib/api/relayKeyEdit";
import {
  EDITION,
  RELAY_APPS,
  mapEditionUrlForHost,
  type RelayAppId,
} from "@/config/edition";
import { extractCodexExperimentalBearerToken } from "@/utils/codexConfigUtils";

export type UnsupportedReason =
  | "noGroup"
  | "claudeOnly"
  | "platform"
  | "dispatchOff";

export type ToolSupport =
  | { app: RelayAppId; supported: true }
  | { app: RelayAppId; supported: false; reason: UnsupportedReason };

type GroupRule = Pick<
  RelayGroup,
  "platform" | "claudeCodeOnly" | "allowMessagesDispatch"
>;

/**
 * 一个分组能接的工具。Claude Code、Gemini CLI 照控制台「使用密钥」弹窗；Codex 只开放 OpenAI
 * 分组（控制台给其他平台的 Codex 是另一套转接配置，这里不做）。
 */
export function groupTools(group: GroupRule): RelayAppId[] {
  if (!group.platform) return [];
  if (group.claudeCodeOnly) return ["claude"];
  switch (group.platform) {
    case "openai":
      return group.allowMessagesDispatch ? ["claude", "codex"] : ["codex"];
    case "gemini":
      return ["gemini"];
    case "antigravity":
      return ["claude", "gemini"];
    // Grok 的 Claude Code 要另配模型名；typesafe 只给 SystemOne
    case "grok":
    case "typesafe":
      return [];
    // anthropic，以及 deepseek、minimax、composite、kimi 等其余平台：标准的 Claude Code 配置
    default:
      return ["claude"];
  }
}

/** Key 所在的分组：多分组的按 `groupIds`，否则 `groupId`；分组列表里没有的用 Key 自带的分组信息。 */
export function keyGroups(
  key: Pick<RelayApiKey, "groupId" | "groupIds" | "group">,
  groups: readonly RelayGroup[],
): RelayGroup[] {
  const ids =
    key.groupIds && key.groupIds.length > 0
      ? key.groupIds
      : key.groupId != null
        ? [key.groupId]
        : [];
  const byId = new Map(groups.map((group) => [group.id, group]));
  return ids
    .map((id) => byId.get(id) ?? (key.group?.id === id ? key.group : null))
    .filter((group): group is RelayGroup => group !== null);
}

function unsupportedReason(
  app: RelayAppId,
  groups: readonly RelayGroup[],
): UnsupportedReason {
  if (groups.length === 0) return "noGroup";
  if (groups.every((group) => group.claudeCodeOnly)) return "claudeOnly";
  if (
    app === "claude" &&
    groups.some((group) => group.platform === "openai") &&
    !groups.some((group) => group.allowMessagesDispatch)
  ) {
    return "dispatchOff";
  }
  return "platform";
}

/** 三个工具各自能不能用这把 Key、不能的原因 */
export function keyToolSupport(
  key: Pick<RelayApiKey, "groupId" | "groupIds" | "group">,
  groups: readonly RelayGroup[],
): ToolSupport[] {
  const resolved = keyGroups(key, groups);
  const usable = new Set(resolved.flatMap(groupTools));
  return RELAY_APPS.map((app) =>
    usable.has(app)
      ? { app, supported: true }
      : { app, supported: false, reason: unsupportedReason(app, resolved) },
  );
}

export function supportedTools(
  key: Pick<RelayApiKey, "groupId" | "groupIds" | "group">,
  groups: readonly RelayGroup[],
): RelayAppId[] {
  return keyToolSupport(key, groups)
    .filter((support) => support.supported)
    .map((support) => support.app);
}

export function groupAllowsImageGeneration(
  group: Pick<RelayGroup, "allowImageGeneration"> | null | undefined,
): boolean | undefined {
  return typeof group?.allowImageGeneration === "boolean"
    ? group.allowImageGeneration
    : undefined;
}

export interface CodexImageFallbackConfig {
  enabled?: boolean;
  groupName?: string | null;
  price?: number | null;
}

export interface CodexImageSupportInfo {
  allowed: boolean | undefined;
  viaFallback: boolean;
  fallbackGroupName?: string;
  fallbackPrice?: number | null;
}

export interface CodexImageGroupOption {
  id: "default" | number;
  name: string;
  price?: number | null;
  isDefault?: boolean;
}

export interface CodexImageGroupSelection {
  canSwitch: boolean;
  currentId: "default" | number;
  currentName: string;
  currentPrice?: number | null;
  options: CodexImageGroupOption[];
}

function isOpenAiImageGroup(group: RelayGroup): boolean {
  return (
    group.platform.trim().toLowerCase() === "openai" &&
    group.allowImageGeneration === true
  );
}

/**
 * 计算首页 Codex 卡片「生图分组」切换器可选项与当前选中态：
 * 仅在 Key 至少绑定了一个非生图主分组（避免改坏单分组纯生图 Key）且可选生图分组 > 1 时允许切换。
 */
export function codexImageGroupSelection(
  key: Pick<RelayApiKey, "groupId" | "groupIds" | "group"> & {
    allowedModels?: readonly string[] | null;
  },
  groups: readonly RelayGroup[],
  fallback?: CodexImageFallbackConfig,
): CodexImageGroupSelection | undefined {
  const resolved = keyGroups(key, groups);
  if (resolved.length === 0) return undefined;

  const nonImageGroups = resolved.filter(
    (g) => g.allowImageGeneration !== true,
  );
  const boundImageGroups = resolved.filter(isOpenAiImageGroup);

  const imageGroups = groups
    .filter(isOpenAiImageGroup)
    .slice()
    .sort((a, b) => {
      const pa =
        a.imagePrice1k != null && a.imagePrice1k > 0
          ? a.imagePrice1k
          : Number.POSITIVE_INFINITY;
      const pb =
        b.imagePrice1k != null && b.imagePrice1k > 0
          ? b.imagePrice1k
          : Number.POSITIVE_INFINITY;
      if (pa !== pb) return pa - pb;
      return a.id - b.id;
    });

  const options: CodexImageGroupOption[] = [];
  if (fallback?.enabled === true) {
    options.push({
      id: "default",
      name: fallback.groupName?.trim() || "",
      price: fallback.price ?? null,
      isDefault: true,
    });
  }
  for (const g of imageGroups) {
    options.push({
      id: g.id,
      name: g.name,
      price: g.imagePrice1k ?? null,
    });
  }

  const canSwitch = nonImageGroups.length > 0 && options.length > 1;
  if (boundImageGroups.length > 0) {
    const active = boundImageGroups[0];
    return {
      canSwitch,
      currentId: active.id,
      currentName: active.name,
      currentPrice: active.imagePrice1k ?? null,
      options,
    };
  }

  const fallbackName = fallback?.groupName?.trim() || "";
  return {
    canSwitch,
    currentId: "default",
    currentName: fallbackName,
    currentPrice: fallback?.price ?? null,
    options,
  };
}

/**
 * 计算切换 Codex 生图分组后的 `groupId` / `groupIds`：
 * 保留原有非生图主分组（顺序不变），将旧的 OpenAI 生图分组替换为 `target`（`"default"` 则仅保留主分组，走站点默认回退）。
 */
export function computeNextCodexImageGroupIds(
  key: Pick<RelayApiKey, "groupId" | "groupIds" | "group">,
  groups: readonly RelayGroup[],
  target: "default" | number,
): { groupId: number; groupIds: number[] } | null {
  const orderedIds: number[] = [];
  const pushId = (id: number | null | undefined) => {
    if (typeof id === "number" && id > 0 && !orderedIds.includes(id)) {
      orderedIds.push(id);
    }
  };
  pushId(key.groupId ?? key.group?.id);
  for (const id of key.groupIds ?? []) pushId(id);

  const imageGroupIdSet = new Set(
    groups.filter(isOpenAiImageGroup).map((g) => g.id),
  );
  const baseIds = orderedIds.filter((id) => !imageGroupIdSet.has(id));
  if (baseIds.length === 0) return null;

  if (target === "default") {
    return { groupId: baseIds[0], groupIds: baseIds };
  }
  return {
    groupId: baseIds[0],
    groupIds: baseIds.includes(target) ? baseIds : [...baseIds, target],
  };
}

/**
 * 判断这把 Key 用于 Codex 时是否允许原生生图扩展（含跨分组生图回退）：
 * 优先看绑定的 OpenAI 分组，任一分组允许即直接允许；
 * 全部明确为 false 时，若站点启用了 Codex 跨分组生图回退且 Key 为 OpenAI 分组、
 * 模型白名单未排除 `gpt-image*`，则通过回退允许。
 */
export function codexImageGenerationInfo(
  key: Pick<RelayApiKey, "groupId" | "groupIds" | "group"> & {
    allowedModels?: readonly string[] | null;
  },
  groups: readonly RelayGroup[],
  fallback?: CodexImageFallbackConfig,
): CodexImageSupportInfo {
  const resolved = keyGroups(key, groups);
  if (resolved.length === 0) {
    return { allowed: undefined, viaFallback: false };
  }
  const matching = resolved.filter(
    (group) => group.platform.trim().toLowerCase() === "openai",
  );
  const target = matching.length > 0 ? matching : resolved;
  if (target.some((group) => group.allowImageGeneration === true)) {
    return { allowed: true, viaFallback: false };
  }
  if (target.some((group) => group.allowImageGeneration === undefined)) {
    return { allowed: undefined, viaFallback: false };
  }
  const isOpenAi = target.some(
    (group) => group.platform.trim().toLowerCase() === "openai",
  );
  if (isOpenAi && fallback?.enabled === true) {
    const allowedModels = keyAllowedModels(key);
    const allowsGptImage =
      allowedModels.length === 0 ||
      allowedModels.some((m) => m.trim().toLowerCase().startsWith("gpt-image"));
    if (allowsGptImage) {
      const groupName = fallback.groupName?.trim() || undefined;
      return {
        allowed: true,
        viaFallback: true,
        ...(groupName ? { fallbackGroupName: groupName } : {}),
        fallbackPrice: fallback.price ?? null,
      };
    }
  }
  return { allowed: false, viaFallback: false };
}

/**
 * 判断这把 Key 用于 Codex 时是否允许原生生图扩展：
 * 与网页端 UseKeyModal 一致，优先看绑定的 OpenAI 分组，任一分组允许即允许；
 * 全部明确为 false 时按跨分组生图回退判定；若分组未知或缺少该字段返回 undefined。
 */
export function codexAllowsImageGeneration(
  key: Pick<RelayApiKey, "groupId" | "groupIds" | "group"> & {
    allowedModels?: readonly string[] | null;
  },
  groups: readonly RelayGroup[],
  fallback?: CodexImageFallbackConfig,
): boolean | undefined {
  return codexImageGenerationInfo(key, groups, fallback).allowed;
}

/**
 * 工具配置里写的请求地址：Antigravity 分组的 Key 要走 `/antigravity`，其余走根地址
 * （明确给出根地址，好把以前写进去的 `/antigravity` 改回来）。
 */
export function relayBaseUrlFor(
  key: Pick<RelayApiKey, "groupId" | "groupIds" | "group">,
  groups: readonly RelayGroup[],
  preferredOrigin?: string | null,
): string {
  const resolved = keyGroups(key, groups);
  const antigravity =
    resolved.length > 0 &&
    resolved.every((group) => group.platform === "antigravity");
  const base = antigravity
    ? `${EDITION.relayBaseUrl}/antigravity`
    : EDITION.relayBaseUrl;
  return preferredOrigin?.trim()
    ? mapEditionUrlForHost(base, preferredOrigin)
    : base;
}

/** 打码显示：前 6 位 + … + 后 4 位；太短的只留前 3 位。 */
export function maskKey(key: string): string {
  const value = key.trim();
  if (value.length <= 12) return `${value.slice(0, 3)}…`;
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

/** 按过期时间判断 Key 是否已过期（状态字段未及时更新时兜底）。 */
export function isKeyExpiredByTime(
  key: Pick<RelayApiKey, "expiresAt">,
  nowMs: number = Date.now(),
): boolean {
  if (!key.expiresAt) return false;
  const ts = Date.parse(key.expiresAt);
  return Number.isFinite(ts) && ts <= nowMs;
}

export type KeyStatusTone = "ok" | "warn" | "off";

/** 已知的状态才有专门的文案键；其余照原样显示 */
export const KNOWN_KEY_STATUSES = [
  "active",
  "inactive",
  "quota_exhausted",
  "expired",
] as const;
export type KnownKeyStatus = (typeof KNOWN_KEY_STATUSES)[number];

export function isKnownKeyStatus(status: string): status is KnownKeyStatus {
  return (KNOWN_KEY_STATUSES as readonly string[]).includes(status);
}

export function keyStatusTone(status: string): KeyStatusTone {
  if (status === "active") return "ok";
  if (status === "inactive") return "off";
  return "warn";
}

/** 工具配置里的中转站 Key（三个工具各自存的位置不同），没有时返回 undefined */
export function relayProviderKey(
  appId: RelayAppId,
  settingsConfig: Record<string, any> | undefined,
): string | undefined {
  const settings = settingsConfig ?? {};
  let value: unknown;
  if (appId === "claude") {
    const token =
      typeof settings.env?.ANTHROPIC_AUTH_TOKEN === "string"
        ? settings.env.ANTHROPIC_AUTH_TOKEN.trim()
        : "";
    const apiKey =
      typeof settings.env?.ANTHROPIC_API_KEY === "string"
        ? settings.env.ANTHROPIC_API_KEY.trim()
        : "";
    value = token || apiKey || undefined;
  } else if (appId === "codex") {
    const authKey =
      typeof settings.auth?.OPENAI_API_KEY === "string"
        ? settings.auth.OPENAI_API_KEY.trim()
        : "";
    value = authKey || extractCodexExperimentalBearerToken(settings.config);
  } else {
    value = settings.env?.GEMINI_API_KEY;
  }
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
