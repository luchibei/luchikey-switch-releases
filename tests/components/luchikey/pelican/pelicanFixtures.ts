import type {
  PelicanItemDetail,
  PelicanShowcase,
  PelicanShowcaseGroup,
  PelicanShowcaseItem,
} from "@/lib/api/relayPelican";

/** 测试用的作品和分组（编造的数据，不是真实用户的） */

export const SIGNED_IN = {
  signedIn: true,
  user: { id: 42, email: "user@example.com", username: "lk" },
  remembered: true,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
};

export const SIGNED_OUT = { ...SIGNED_IN, signedIn: false, user: null };

export const GENERATED_AT = "2026-11-30T12:00:00Z";

/** 静态的 SVG 作品（有一个圆：用来确认作品的节点从不进应用的文档） */
export const STATIC_SVG =
  "<svg width='40' height='30'><circle id='pelican-body' r='5'/></svg>";

/** 动画靠脚本的作品 */
export const SCRIPTED_HTML =
  "<html><body><canvas id='c'></canvas><script>draw()</script></body></html>";

export function item(
  id: number,
  groupId: number,
  overrides: Partial<PelicanShowcaseItem> = {},
): PelicanShowcaseItem {
  return {
    id,
    groupId,
    model: `model-${id}`,
    reasoningEffort: null,
    latencyMs: null,
    generatedAt: GENERATED_AT,
    ...overrides,
  };
}

export function group(
  id: number,
  name: string,
  items: PelicanShowcaseItem[],
  platform = "openai",
): PelicanShowcaseGroup {
  return { id, name, platform, items };
}

/** Claude 组 2 个、GPT 组 10 个（超过每组 8 张）、空组 */
export function showcase(
  overrides: Partial<PelicanShowcase> = {},
): PelicanShowcase {
  return {
    enabled: true,
    apiEnabled: false,
    maxItems: 20,
    retentionDays: 7,
    groups: [
      group(
        3,
        "Claude 组",
        [
          item(31, 3, {
            model: "claude-x",
            reasoningEffort: "high",
            latencyMs: 12300,
          }),
          item(32, 3, { model: "claude-y", reasoningEffort: "unknown" }),
        ],
        "anthropic",
      ),
      group(
        4,
        "GPT 组",
        Array.from({ length: 10 }, (_, index) => item(41 + index, 4)),
      ),
      group(5, "空组", [], "gemini"),
    ],
    ...overrides,
  };
}

export function detail(
  id: number,
  responseText = STATIC_SVG,
): PelicanItemDetail {
  return {
    id,
    groupId: 3,
    model: `model-${id}`,
    reasoningEffort: null,
    latencyMs: null,
    generatedAt: GENERATED_AT,
    responseText,
  };
}

export const NOT_FOUND = {
  kind: "notFound",
  status: 404,
  reason: "PELICAN_SHOWCASE_ITEM_NOT_FOUND",
  message: "pelican showcase item not found",
};

export const BROKEN = {
  kind: "unexpectedResponse",
  message: "pelican.item: response_text Expected string",
};
