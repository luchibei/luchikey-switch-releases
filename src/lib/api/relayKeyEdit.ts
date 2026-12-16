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
    openai_default_service_tier: z.unknown(),
    openai_default_fast_mode: z.unknown(),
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

/** 从 Key 列表对象中安全读取模型白名单（兼容新旧后端返回） */
export function keyAllowedModels(key: unknown): string[] {
  if (!key || typeof key !== "object") return [];
  const raw = (key as { allowedModels?: unknown }).allowedModels;
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(
      raw
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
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
