import { z } from "zod";
import { list, num, relayCall } from "./relayGateway";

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
  /** OpenAI 默认服务档位（default / priority / ultrafast） */
  openaiDefaultServiceTier?: "default" | "priority" | "ultrafast" | null;
  /** OpenAI 默认快速模式（必须与档位一致：`tier !== "default"`） */
  openaiDefaultFastMode?: boolean;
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
    ["openai_default_service_tier", update.openaiDefaultServiceTier],
    ["openai_default_fast_mode", update.openaiDefaultFastMode],
  ];
  return Object.fromEntries(fields.filter(([, value]) => value !== undefined));
}

/** 列表里没有、编辑时要的几项（`GET /api/v1/keys/:id`） */
const DetailSchema = z
  .object({
    ip_whitelist: list(z.string()),
    ip_blacklist: list(z.string()),
    concurrency_limit: num(),
    group_id: z.number().int().positive().nullish(),
    group_ids: z.array(z.number().int().positive()).nullish(),
    openai_default_service_tier: z.string().nullish(),
    openai_default_fast_mode: z.boolean().optional(),
  })
  .transform((key) => {
    const rawTier = key.openai_default_service_tier;
    const openaiDefaultServiceTier:
      | "default"
      | "priority"
      | "ultrafast"
      | null =
      rawTier === "default" || rawTier === "priority" || rawTier === "ultrafast"
        ? rawTier
        : null;
    const openaiDefaultFastMode =
      key.openai_default_fast_mode ??
      (openaiDefaultServiceTier !== null &&
        openaiDefaultServiceTier !== "default");
    return {
      ipWhitelist: key.ip_whitelist,
      ipBlacklist: key.ip_blacklist,
      /** 0 = 不限 */
      concurrencyLimit: key.concurrency_limit,
      ...(rawTier !== undefined && { openaiDefaultServiceTier }),
      ...(key.openai_default_fast_mode !== undefined && {
        openaiDefaultFastMode,
      }),
      // 分组：网关给了才有（主分组排第一）；没给时编辑框用列表里的
      ...(key.group_id !== undefined && { groupId: key.group_id }),
      ...(key.group_ids != null && { groupIds: key.group_ids }),
    };
  });

export type KeyDetail = z.output<typeof DetailSchema>;

/** 改完以后列表整页重取（Key 列表的格式由 `relayAccountApi.keys` 定），这里只要请求成功 */
const UpdatedSchema = z.unknown();

export const keyEditApi = {
  detail: (id: number): Promise<KeyDetail> =>
    relayCall("keys.get", DetailSchema, { path: { id: String(id) } }),

  update: async (id: number, update: KeyUpdate): Promise<void> => {
    await relayCall("keys.update", UpdatedSchema, {
      path: { id: String(id) },
      body: keyUpdateBody(update),
    });
  },
};
