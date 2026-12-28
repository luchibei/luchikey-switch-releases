/**
 * LuchiKey 版：一把中转站 Key 能接哪些工具、怎么显示。
 *
 * 看 Key 所在分组的平台（规则见 {@link groupTools}）。多分组的 Key 取各分组的并集。
 */
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import {
  EDITION,
  RELAY_APPS,
  mapEditionUrlForHost,
  type RelayAppId,
} from "@/config/edition";
import { extractCodexExperimentalBearerToken } from "@/utils/codexConfigUtils";

function readKeyAllowedModels(key: unknown): string[] {
  if (!key || typeof key !== "object") return [];
  const raw = (key as { allowedModels?: unknown }).allowedModels;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  return out;
}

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
  if (group.claudeCodeOnly) return ["claude-desktop", "claude"];
  switch (group.platform) {
    case "openai":
      return group.allowMessagesDispatch
        ? ["claude-desktop", "claude", "codex"]
        : ["codex"];
    case "gemini":
      return ["gemini"];
    case "antigravity":
      return ["claude-desktop", "claude", "gemini"];
    case "composite":
      return ["claude-desktop", "claude", "codex", "gemini"];
    // Grok 的 Claude Code 要另配模型名；typesafe 只给 SystemOne
    case "grok":
    case "typesafe":
      return [];
    // anthropic，以及 deepseek、minimax、kimi 等其余平台：标准的 Claude 配置
    default:
      return ["claude-desktop", "claude"];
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
    (app === "claude" || app === "claude-desktop") &&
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

function isOpenAiGroup(group: Pick<RelayGroup, "platform">): boolean {
  return group.platform.trim().toLowerCase() === "openai";
}

function isOpenAiImageGroup(group: RelayGroup): boolean {
  return isOpenAiGroup(group) && group.allowImageGeneration === true;
}

const CODEX_IMAGE_PROBE_MODELS = [
  "gpt-image-1",
  "gpt-image-1.5",
  "gpt-image-2",
  "gpt-image-2.5-flare",
  "gpt-image-2.6-flare",
] as const;

/**
 * 与线上 Sub2API `constants/models.ts` (`isModelAllowedByList`) 一致的通配符模型匹配：
 * 支持 `*` 锚定通配（如 `gpt-*`、`*image*`、`*`）并剥离 `models/` 前缀。
 */
export function isModelAllowedByList(
  model: string,
  allowedModels?: readonly string[] | null,
): boolean {
  const list = (allowedModels ?? []).map((m) => m.trim()).filter(Boolean);
  if (list.length === 0) return true;
  const target = model
    .trim()
    .replace(/^models\//i, "")
    .toLowerCase();
  if (!target) return false;
  return list.some((pattern) => {
    const parts = pattern
      .replace(/^models\//i, "")
      .toLowerCase()
      .split("*");
    if (parts.length === 1) return target === parts[0];
    if (!target.startsWith(parts[0])) return false;
    let offset = parts[0].length;
    for (const part of parts.slice(1, -1)) {
      const index = target.indexOf(part, offset);
      if (index < 0) return false;
      offset = index + part.length;
    }
    return target.slice(offset).endsWith(parts[parts.length - 1]);
  });
}

export function allowedModelsPermitCodexImage(
  allowedModels?: readonly string[] | null,
): boolean {
  const list = (allowedModels ?? []).map((m) => m.trim()).filter(Boolean);
  if (list.length === 0) return true;
  return (
    CODEX_IMAGE_PROBE_MODELS.some((m) => isModelAllowedByList(m, list)) ||
    list.some((m) =>
      m
        .replace(/^models\//i, "")
        .toLowerCase()
        .startsWith("gpt-image"),
    )
  );
}

/**
 * 计算首页 Codex 卡片「生图分组」切换器可选项与当前选中态：
 * 仅在剥离可替换 OpenAI 生图分组后仍至少保留 1 个活跃的 `openai` 文本主分组（避免改坏
 * 单分组纯生图 Key 或 `[Anthropic + 唯一 OpenAI(生图)]` 跨平台 Key）且去重后可选生图分组 > 1 时允许切换。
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

  const baseGroups = resolved.filter((g) => !isOpenAiImageGroup(g));
  const hasOpenAiBaseGroup = baseGroups.some(isOpenAiGroup);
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

  const fallbackName = fallback?.groupName?.trim() || "";
  const fallbackNameNorm = fallbackName.toLowerCase();
  const options: CodexImageGroupOption[] = [];
  if (fallback?.enabled === true) {
    const matchedFallbackGroup = fallbackNameNorm
      ? imageGroups.find(
          (g) => g.name.trim().toLowerCase() === fallbackNameNorm,
        )
      : undefined;
    options.push({
      id: "default",
      name: fallbackName,
      price: fallback.price ?? matchedFallbackGroup?.imagePrice1k ?? null,
      isDefault: true,
    });
  }
  for (const g of imageGroups) {
    // 站点默认回退分组必然出现在公开 OpenAI 生图分组列表里：按名称合并去重，避免下拉重复列出同名选项
    if (
      fallback?.enabled === true &&
      fallbackNameNorm &&
      g.name.trim().toLowerCase() === fallbackNameNorm
    ) {
      continue;
    }
    options.push({
      id: g.id,
      name: g.name,
      price: g.imagePrice1k ?? null,
    });
  }

  const canSwitch = hasOpenAiBaseGroup && options.length > 1;
  if (boundImageGroups.length > 0) {
    const active = boundImageGroups[0];
    const matchesDefault =
      fallback?.enabled === true &&
      Boolean(fallbackNameNorm) &&
      active.name.trim().toLowerCase() === fallbackNameNorm;
    return {
      canSwitch,
      currentId: matchesDefault ? "default" : active.id,
      currentName: active.name,
      currentPrice: matchesDefault
        ? (fallback?.price ?? active.imagePrice1k ?? null)
        : (active.imagePrice1k ?? null),
      options,
    };
  }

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
 * 强制校验剥离生图分组后仍至少保留 1 个 `openai` 编码主分组，防止误删唯一 OpenAI 分组导致 Codex 彻底瘫痪。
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

  const byId = new Map<number, RelayGroup>(groups.map((g) => [g.id, g]));
  if (key.group && !byId.has(key.group.id)) {
    byId.set(key.group.id, key.group);
  }
  const imageGroupIdSet = new Set(
    [...byId.values()].filter(isOpenAiImageGroup).map((g) => g.id),
  );
  const baseIds = orderedIds.filter((id) => !imageGroupIdSet.has(id));
  if (baseIds.length === 0) return null;

  const hasOpenAiBase = baseIds.some((id) => {
    const group = byId.get(id);
    return group != null && isOpenAiGroup(group);
  });
  if (!hasOpenAiBase) return null;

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
 * 直连生图分组与跨分组回退均通过 `allowedModels` 通配符匹配校验是否放行 `gpt-image-*`。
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
  const allowedModels = readKeyAllowedModels(key);
  const modelListAllowsImage = allowedModelsPermitCodexImage(allowedModels);
  if (!modelListAllowsImage) {
    return { allowed: false, viaFallback: false };
  }

  const matching = resolved.filter(isOpenAiGroup);
  const target = matching.length > 0 ? matching : resolved;
  if (target.some((group) => group.allowImageGeneration === true)) {
    return { allowed: true, viaFallback: false };
  }
  if (target.some((group) => group.allowImageGeneration === undefined)) {
    return { allowed: undefined, viaFallback: false };
  }
  const isOpenAi = target.some(isOpenAiGroup);
  if (isOpenAi && fallback?.enabled === true) {
    const groupName = fallback.groupName?.trim() || undefined;
    return {
      allowed: true,
      viaFallback: true,
      ...(groupName ? { fallbackGroupName: groupName } : {}),
      fallbackPrice: fallback.price ?? null,
    };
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

/** 兼容网关可能返回的 `"disabled"` 别名：界面展示与一键启用按 `"inactive"` 处理，出站 PATCH 仍只发 `"active" | "inactive"`。 */
export function normalizeKeyStatus(status: string): string {
  return status === "disabled" ? "inactive" : status;
}

export function isInactiveKeyStatus(status: string): boolean {
  return normalizeKeyStatus(status) === "inactive";
}

export function isKnownKeyStatus(status: string): status is KnownKeyStatus {
  return (KNOWN_KEY_STATUSES as readonly string[]).includes(
    normalizeKeyStatus(status),
  );
}

export function keyStatusTone(status: string): KeyStatusTone {
  const normalized = normalizeKeyStatus(status);
  if (normalized === "active") return "ok";
  if (normalized === "inactive") return "off";
  return "warn";
}

/** 工具配置里的中转站 Key（三个工具各自存的位置不同），没有时返回 undefined */
export function relayProviderKey(
  appId: RelayAppId,
  settingsConfig: Record<string, any> | undefined,
): string | undefined {
  const settings = settingsConfig ?? {};
  let value: unknown;
  if (appId === "claude" || appId === "claude-desktop") {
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
