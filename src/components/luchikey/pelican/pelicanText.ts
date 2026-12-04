import type { TFunction } from "i18next";
import type {
  PelicanShowcase,
  PelicanShowcaseGroup,
  PelicanShowcaseItem,
} from "@/lib/api/relayPelican";
import { formatDateTime } from "@/lib/luchikey/format";
import { formatPlatformName } from "@/lib/luchikey/relay";

/** 网关认的推理强度；别的写法不显示 */
const KNOWN_EFFORTS = new Set(["minimal", "low", "medium", "high", "xhigh"]);

/** 「高推理」；没有或不认识时 null */
export function effortLabel(
  t: TFunction,
  effort: string | null,
): string | null {
  const key = effort?.trim().toLowerCase() ?? "";
  return KNOWN_EFFORTS.has(key) ? t(`luchikey.pelican.effort.${key}`) : null;
}

/** 「耗时 12.3 秒」；没有耗时或不大于 0 时 null */
export function durationLabel(
  t: TFunction,
  latencyMs: number | null,
): string | null {
  return latencyMs !== null && latencyMs > 0
    ? t("luchikey.pelican.duration", { seconds: (latencyMs / 1000).toFixed(1) })
    : null;
}

/** 卡片第二行：「高推理 · 耗时 12.3 秒」（两样都没有时空串） */
export function itemFacts(t: TFunction, item: PelicanShowcaseItem): string {
  return [
    effortLabel(t, item.reasoningEffort),
    durationLabel(t, item.latencyMs),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** 分组名；为空时用平台名 */
export function groupName(t: TFunction, group: PelicanShowcaseGroup): string {
  return group.name.trim() || formatPlatformName(group.platform, t);
}

/** 「共 N 个作品 · 每个分组最多保留 M 个 · 保留 D 天」 */
export function showcaseRules(t: TFunction, data: PelicanShowcase): string {
  const total = data.groups.reduce((sum, g) => sum + g.items.length, 0);
  return [
    t("luchikey.pelican.itemCount", { count: total }),
    data.maxItems > 0
      ? t("luchikey.pelican.keepRule", { n: data.maxItems })
      : null,
    data.retentionDays > 0
      ? t("luchikey.pelican.retentionRule", { count: data.retentionDays })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** 分组副标题：「OpenAI · 3 个作品 · 最近 11-30 20:00」（作品最新在前） */
export function groupMeta(
  t: TFunction,
  group: PelicanShowcaseGroup,
  locale: string,
): string {
  const platform = formatPlatformName(group.platform, t);
  const latest = group.items[0]?.generatedAt;
  return [
    t("luchikey.pelican.groupMeta", {
      platform,
      count: group.items.length,
    }),
    latest
      ? t("luchikey.pelican.groupLatest", {
          time: formatDateTime(latest, locale),
        })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
