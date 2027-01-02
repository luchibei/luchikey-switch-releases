import { z } from "zod";
import { list, num, relayCall, type RelayEndpoint } from "./relayGateway";

/**
 * 改一把 Key（网关 `PUT /api/v1/keys/:id`）。只发改了的字段：没给的字段网关不动。
 * 额度、限速的 0 表示不限；IP 名单给空列表就是清空；`expiresAt` 给 null 表示永不过期。
 */
export interface KeyUpdate {
  name?: string;
  /** 换分组：groupIds 是全部分组、主分组排第一（网关要求和 groupId 一样） */
  groupId?: number;
  groupIds?: number[];
  status?: "active" | "inactive";
  /** 美元，0 = 不限 */
  quota?: number;
  /** 把已用额度清零 */
  resetQuota?: boolean;
  /** RFC 3339；null = 永不过期 */
  expiresAt?: string | null;
  ipWhitelist?: string[];
  ipBlacklist?: string[];
  /** 0 = 不限 */
  concurrencyLimit?: number;
  /** 5 小时 / 1 天 / 7 天的花费上限（美元），0 = 不限 */
  rateLimit5h?: number;
  rateLimit1d?: number;
  rateLimit7d?: number;
  /** 把三个限速窗口的用量清零 */
  resetRateLimitUsage?: boolean;
  /** 允许调用的模型白名单；空数组表示不限制 */
  allowedModels?: string[];
  // 按 Key 的 OpenAI 默认档位（openai_default_service_tier / fast_mode）网关已退役，不再发
}

/** 前端的字段名换成网关的；没给的不发 */
export function keyUpdateBody(update: KeyUpdate): Record<string, unknown> {
  const fields: Array<[string, unknown]> = [
    ["name", update.name],
    ["group_id", update.groupId],
    ["group_ids", update.groupIds],
    ["status", update.status],
    ["quota", update.quota],
    ["reset_quota", update.resetQuota],
    // 网关：空字符串表示清掉到期时间
    [
      "expires_at",
      update.expiresAt === null ? "" : (update.expiresAt ?? undefined),
    ],
    ["ip_whitelist", update.ipWhitelist],
    ["ip_blacklist", update.ipBlacklist],
    ["concurrency_limit", update.concurrencyLimit],
    ["rate_limit_5h", update.rateLimit5h],
    ["rate_limit_1d", update.rateLimit1d],
    ["rate_limit_7d", update.rateLimit7d],
    ["reset_rate_limit_usage", update.resetRateLimitUsage],
    ["allowed_models", update.allowedModels],
  ];
  return Object.fromEntries(fields.filter(([, value]) => value !== undefined));
}

type RetiredServiceTier = "default" | "priority" | "ultrafast";

/** 老 Key 上留着的 OpenAI 默认档位：认得的三种照读，别的（包括不是字符串的）当没设 */
function retiredServiceTier(raw: unknown): RetiredServiceTier | null {
  return raw === "default" || raw === "priority" || raw === "ultrafast"
    ? raw
    : null;
}

/** 列表里没有、编辑时要的几项（`GET /api/v1/keys/:id`） */
const DetailSchema = z
  .object({
    ip_whitelist: list(z.string()),
    ip_blacklist: list(z.string()),
    allowed_models: z.array(z.string()).nullish(),
    concurrency_limit: num(),
    group_id: z.number().int().positive().nullish(),
    group_ids: z.array(z.number().int().positive()).nullish(),
    // 按 Key 的 OpenAI 默认档位网关已退役（不再发）：只为读得出老 Key，值不对也不让整个详情读失败
    openai_default_service_tier: z.unknown().optional(),
    openai_default_fast_mode: z.unknown().optional(),
  })
  .transform((key) => {
    const rawTier = key.openai_default_service_tier;
    const rawFast = key.openai_default_fast_mode;
    return {
      ipWhitelist: key.ip_whitelist,
      ipBlacklist: key.ip_blacklist,
      ...(key.allowed_models != null && { allowedModels: key.allowed_models }),
      /** 0 = 不限 */
      concurrencyLimit: key.concurrency_limit,
      ...(rawTier !== undefined && {
        openaiDefaultServiceTier: retiredServiceTier(rawTier),
      }),
      ...(typeof rawFast === "boolean" && { openaiDefaultFastMode: rawFast }),
      // 分组：网关给了才有（主分组排第一）；没给时编辑框用列表里的
      ...(key.group_id !== undefined && { groupId: key.group_id }),
      ...(key.group_ids != null && { groupIds: key.group_ids }),
    };
  });

export type KeyDetail = z.output<typeof DetailSchema>;

/** 改完以后列表整页重取（Key 列表的格式由 `relayAccountApi.keys` 定），这里只要请求成功 */
const UpdatedSchema = z.unknown();

const GroupModelItemSchema = z.union([
  z.string(),
  z
    .object({ id: z.string().optional(), name: z.string().optional() })
    .transform((item) => item.id ?? item.name ?? ""),
]);

const GroupModelsSchema = z
  .union([
    z.array(GroupModelItemSchema),
    z
      .object({
        models: z.array(GroupModelItemSchema).optional(),
        items: z.array(GroupModelItemSchema).optional(),
      })
      .transform((obj) => obj.models ?? obj.items ?? []),
  ])
  .transform((items) => [
    ...new Set(items.map((item) => item.trim()).filter(Boolean)),
  ]);

export const MAX_ALLOWED_MODELS = 100;
export const MAX_ALLOWED_MODEL_BYTES = 200;

const CONTROL_CHAR_RE = /[\s\u0000-\u001f\u007f-\u009f]/;
const utf8Encoder =
  typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

/** UTF-8 字节长度（与 Go/Rust 后端 `len(s)` 对齐） */
export function utf8ByteLength(value: string): number {
  if (utf8Encoder) return utf8Encoder.encode(value).length;
  return unescape(encodeURIComponent(value)).length;
}

/** 网关锚定 `*` 通配符匹配（忽略大小写并剥离字面 `models/` 前缀） */
export function globStarMatches(pattern: string, candidate: string): boolean {
  const cleanPattern = pattern
    .trim()
    .replace(/^models\//i, "")
    .toLowerCase();
  const cleanCandidate = candidate
    .trim()
    .replace(/^models\//i, "")
    .toLowerCase();
  if (!cleanPattern || !cleanCandidate) return false;
  const parts = cleanPattern.split("*");
  if (parts.length === 1) return cleanCandidate === parts[0];
  if (!cleanCandidate.startsWith(parts[0])) return false;
  let offset = parts[0].length;
  for (let i = 1; i < parts.length - 1; i += 1) {
    const part = parts[i];
    const index = cleanCandidate.indexOf(part, offset);
    if (index < 0) return false;
    offset = index + part.length;
  }
  return cleanCandidate.slice(offset).endsWith(parts[parts.length - 1]);
}

export function isModelAllowedByList(
  model: string,
  allowedModels?: readonly string[] | null,
): boolean {
  const list = (allowedModels ?? []).map((m) => m.trim()).filter(Boolean);
  if (list.length === 0) return true;
  return list.some((pattern) => globStarMatches(pattern, model));
}

export function resolveAllowedModelFallback(
  preferredModel: string,
  allowedModels?: readonly string[] | null,
  knownCandidates: readonly string[] = [
    "gpt-6.2-sol",
    "gpt-6.3-astra",
    "claude-sonnet-5-5",
    "gemini-3.8-flash",
    "grok-4.7",
  ],
): string {
  const list = (allowedModels ?? []).map((m) => m.trim()).filter(Boolean);
  if (list.length === 0 || isModelAllowedByList(preferredModel, list)) {
    return preferredModel;
  }
  const firstConcrete = list.find((m) => !m.includes("*"));
  if (firstConcrete) return firstConcrete;
  const matchedKnown = knownCandidates.find((m) =>
    isModelAllowedByList(m, list),
  );
  if (matchedKnown) return matchedKnown;
  const stripped = list[0].replace(/\*+/g, "").replace(/[-./]+$/, "");
  return stripped || preferredModel;
}

/** 规范化模型白名单：裁剪空白、忽略大小写去重（保留首个大小写写法） */
export function normalizeAllowedModels(
  models: readonly string[] | null | undefined,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of models ?? []) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export type AllowedModelsValidationError =
  | { kind: "tooMany" }
  | { kind: "tooLong"; model: string }
  | { kind: "invalidChars"; model: string };

/** 与 Rust `key_rules.rs` / Go `api_key_allowed_models.go` 对齐：最多 100 项、单项 ≤ 200 UTF-8 字节、禁止空白与控制字符 */
export function validateAllowedModels(
  models: readonly string[],
): AllowedModelsValidationError | null {
  const normalized = normalizeAllowedModels(models);
  if (normalized.length > MAX_ALLOWED_MODELS) {
    return { kind: "tooMany" };
  }
  for (const model of normalized) {
    if (CONTROL_CHAR_RE.test(model)) {
      return { kind: "invalidChars", model };
    }
    if (utf8ByteLength(model) > MAX_ALLOWED_MODEL_BYTES) {
      return { kind: "tooLong", model };
    }
  }
  return null;
}

/**
 * 判定白名单条目是否与分组可用模型兼容：
 * - 包含 `*` 的通配符规则（如 `claude-sonnet-*`）永不硬阻断保存，直接视为兼容；
 * - 精确模型 ID 按忽略大小写比对。
 */
export function isAllowedModelCompatibleWithGroup(
  entry: string,
  groupModels: readonly string[],
): boolean {
  const trimmed = entry.trim();
  if (!trimmed) return true;
  if (trimmed.includes("*")) return true;
  return groupModels.some((model) => globStarMatches(trimmed, model));
}

/** 从 Key 列表对象中安全读取模型白名单（兼容新旧后端返回） */
export function keyAllowedModels(key: unknown): string[] {
  if (!key || typeof key !== "object") return [];
  const raw = (key as { allowedModels?: unknown }).allowedModels;
  if (!Array.isArray(raw)) return [];
  return normalizeAllowedModels(
    raw.filter((item): item is string => typeof item === "string"),
  );
}

export const keyEditApi = {
  detail: (id: number): Promise<KeyDetail> =>
    relayCall("keys.get", DetailSchema, { path: { id: String(id) } }),

  update: async (id: number, update: KeyUpdate): Promise<void> => {
    await relayCall("keys.update", UpdatedSchema, {
      path: { id: String(id) },
      body: keyUpdateBody(update),
    });
  },

  groupModels: (groupId: number): Promise<string[]> =>
    relayCall("groups.models" as RelayEndpoint, GroupModelsSchema, {
      path: { id: String(groupId) },
    }),
};
