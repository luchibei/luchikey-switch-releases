import { z } from "zod";
import type { RelayError } from "./relayAccount";
import {
  bool,
  list,
  num,
  optionalNum,
  optionalStr,
  relayCall,
  str,
} from "./relayGateway";

// ── 鹈鹕测智作品展示 ──────────────────────────────────────────────────────────
// 网关 GET /pelican-showcase 回 { enabled, max_items, retention_days, groups:[{ id, name,
// platform, items:[{ id, group_id, model_id, reasoning_effort, latency_ms, generated_at }] }] }；
// 分组按站点顺序，作品按生成时间从新到旧。展示关闭时 enabled=false、groups=[]。
// 列表只有元数据；作品正文（模型写的 HTML）另取，只能在静态沙箱里显示（见 pelican/）。

const PelicanItemSchema = z
  .object({
    id: num(),
    group_id: num(),
    model_id: str(),
    reasoning_effort: optionalStr(),
    latency_ms: optionalNum(),
    generated_at: str(),
  })
  .transform((p) => ({
    id: p.id,
    groupId: p.group_id,
    model: p.model_id,
    reasoningEffort: p.reasoning_effort,
    latencyMs: p.latency_ms,
    generatedAt: p.generated_at,
  }));

const PelicanGroupSchema = z
  .object({
    id: num(),
    name: str(),
    platform: str(),
    items: list(PelicanItemSchema),
  })
  .transform((g) => ({
    id: g.id,
    name: g.name,
    platform: g.platform,
    items: g.items,
  }));

const PelicanShowcaseSchema = z
  .object({
    enabled: bool(),
    // 管理员开放了「用 API Key 读取作品」（作品页的「作品 API」说明）
    api_enabled: bool(),
    max_items: num(),
    retention_days: num(),
    groups: list(PelicanGroupSchema),
  })
  .transform((d) => ({
    enabled: d.enabled,
    apiEnabled: d.api_enabled,
    maxItems: d.max_items,
    retentionDays: d.retention_days,
    groups: d.groups,
  }));

export type PelicanShowcase = z.output<typeof PelicanShowcaseSchema>;
export type PelicanShowcaseGroup = PelicanShowcase["groups"][number];
export type PelicanShowcaseItem = PelicanShowcaseGroup["items"][number];

/**
 * 单个作品（GET /pelican-showcase/items/{id}）：元数据加模型的原始输出 response_text（可能带
 * ``` 围栏；为空时网关不返回这个字段）。展示关了或作品超出保留范围回 404
 * PELICAN_SHOWCASE_ITEM_NOT_FOUND。原文只交给 pelicanHtml.ts 处理，不进缓存。
 */
const PelicanItemDetailSchema = z
  .object({
    id: num(),
    group_id: num(),
    model_id: str(),
    reasoning_effort: optionalStr(),
    latency_ms: optionalNum(),
    generated_at: str(),
    response_text: str(),
  })
  .transform((p) => ({
    id: p.id,
    groupId: p.group_id,
    model: p.model_id,
    reasoningEffort: p.reasoning_effort,
    latencyMs: p.latency_ms,
    generatedAt: p.generated_at,
    responseText: p.response_text,
  }));

export type PelicanItemDetail = z.output<typeof PelicanItemDetailSchema>;

/** 作品 id 只能是正整数（后端白名单也只收数字 id） */
function invalidItemId(id: number): RelayError {
  return { kind: "invalidRequest", message: `pelican.item: invalid id ${id}` };
}

export const pelicanApi = {
  list: (): Promise<PelicanShowcase> =>
    relayCall("pelican.list", PelicanShowcaseSchema),

  item: (id: number): Promise<PelicanItemDetail> =>
    Number.isSafeInteger(id) && id > 0
      ? relayCall("pelican.item", PelicanItemDetailSchema, {
          path: { id: String(id) },
        })
      : Promise.reject(invalidItemId(id)),
};
