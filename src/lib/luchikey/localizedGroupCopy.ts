/**
 * 分组名称与说明的展示规范化及英文译文映射（纯展示层，绝不改动底层分组 ID/倍率/名称）。
 *
 * 对齐 `sub2api/frontend/src/utils/localizedGroupCopy.ts`：
 * - 清洗 `--` → ` · `、`-5分每张`、重复模型名与独立生图重复单价括号
 * - 覆盖全部 16 个线上分组 + 既有历史分组的 EN 译文映射
 * - 保留 `rawName` 以支持中英文双向搜索匹配
 */

export interface GroupCopy {
  name: string;
  description?: string | null;
}

export interface GroupDisplayInput {
  name?: string | null;
  description?: string | null;
  imageRateIndependent?: boolean;
  image_rate_independent?: boolean;
}

function isEnglish(locale?: string): boolean {
  return Boolean(locale && locale.trim().toLowerCase().startsWith("en"));
}

function isImageRateIndependent(group: {
  imageRateIndependent?: boolean;
  image_rate_independent?: boolean;
}): boolean {
  return Boolean(group.imageRateIndependent ?? group.image_rate_independent);
}

/** Normalize display-only plaza group/description labels (no DB or rate mutation). */
export function normalizePlazaLabel(raw: string): string {
  return raw
    .replace(/\s*--+\s*/g, " · ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .replace(/^(?:·\s*)+|(?:\s*·)+$/g, "")
    .trim();
}

/** Display-only group name formatter shared across plaza filters, cards, and headers. */
export function formatPlazaGroupName(
  group: {
    name?: string | null;
    imageRateIndependent?: boolean;
    image_rate_independent?: boolean;
  },
  locale?: string,
): string {
  const normalized = normalizePlazaLabel(group.name || "");
  if (!normalized) return "";
  if (isImageRateIndependent(group)) {
    const match = normalized.match(/^(.*?)\s*[-·]?\s*(\d+)分每张$/);
    if (match) {
      const prefix = match[1].replace(/[-·\s]+$/, "").trim();
      if (isEnglish(locale)) {
        const yuan = (Number(match[2]) / 100).toFixed(2);
        return prefix ? `${prefix} · ¥${yuan}/img` : `¥${yuan}/img`;
      }
      return prefix ? `${prefix} · ${match[2]}分/张` : `${match[2]}分/张`;
    }
  }
  return normalized;
}

interface PersonalizedGroupTranslation {
  sourceName: string;
  sourceDescription: string | null;
  englishName: string;
  englishDescription: string | null;
}

const personalizedGroupTranslations: readonly PersonalizedGroupTranslation[] = [
  {
    sourceName: "GPT-普通分组",
    sourceDescription: "plus和team混池，稳定性一般",
    englishName: "GPT Standard",
    englishDescription:
      "Mixed Plus and Team account pool with average stability.",
  },
  {
    sourceName: "GPT-Pro",
    sourceDescription: "纯Pro号池，稳定性以及速度非常好，可用5.6-luna模型",
    englishName: "GPT Pro",
    englishDescription:
      "Pro-only account pool with excellent stability and speed; supports the 5.6-luna model.",
  },
  {
    sourceName: "GPT生图",
    sourceDescription: "生图专用",
    englishName: "GPT Image Generation",
    englishDescription: "For image generation.",
  },
  {
    sourceName: "GPT-破甲分组",
    sourceDescription: "容易命中官方违规的请使用这个分组，稳定性一般般",
    englishName: "GPT Policy-Resilient",
    englishDescription:
      "Use this group for requests likely to trigger official policy restrictions; average stability.",
  },
  {
    sourceName: "国产模型",
    sourceDescription: "支持主流国产模型，并且是官网8折价格",
    englishName: "Chinese Models",
    englishDescription:
      "Supports popular Chinese models at 80% of official pricing.",
  },
  {
    sourceName: "Gemini-Pro",
    sourceDescription: "支持生图",
    englishName: "Gemini Pro",
    englishDescription: "Supports image generation.",
  },
  {
    sourceName: "kiro反代",
    sourceDescription: null,
    englishName: "Kiro Proxy",
    englishDescription: null,
  },
  {
    sourceName: "Grok模型",
    sourceDescription: null,
    englishName: "Grok Models",
    englishDescription: null,
  },
  // Live 16-group catalog display-only English translations (raw + displayGroup()-normalized variants).
  {
    sourceName: "GPT-超级特惠90%不降智",
    sourceDescription: "超级特惠，支持部分常用模型，90%不降智，缓存80以上",
    englishName: "GPT Super Saver (90% Full-Strength)",
    englishDescription:
      "Best-value pool for popular models; 90% full-strength routing with 80%+ cache hit rate.",
  },
  {
    sourceName: "GPT-特惠不降智",
    sourceDescription:
      "GPT-特惠不降智(不降智包括gpt-6.3-astra，gpt-6-astra，gpt-6.1-sol，gpt-6.2-astra，gpt-6.2-sol)83%缓存左右",
    englishName: "GPT Saver (Full-Strength)",
    englishDescription:
      "Full-strength routing for gpt-6.3-astra, gpt-6-astra, gpt-6.1-sol, gpt-6.2-astra, and gpt-6.2-sol; ~83% cache hit rate.",
  },
  {
    sourceName: "GPT-不降智gpt-6.3-astra",
    sourceDescription:
      "专注 gpt-6.3-astra 稳定直连通道，适合高复杂推理与代码生成。",
    englishName: "GPT Full-Strength · gpt-6.3-astra",
    englishDescription:
      "Dedicated stable direct route for gpt-6.3-astra, built for complex reasoning and code generation.",
  },
  {
    sourceName: "kiro反代普通",
    sourceDescription:
      "Claude 经济高性价比渠道（0.10 倍率），适合日常开发与轻中度对话任务。",
    englishName: "Kiro Proxy Standard",
    englishDescription:
      "Cost-effective Claude route (0.10x rate) for daily coding and light-to-medium conversations.",
  },
  {
    sourceName: "GPT-普通不降智",
    sourceDescription:
      "GPT-普通(不降智包括gpt-6.3-astra，gpt-6-astra，gpt-6.1-sol，gpt-6.2-astra，gpt-6.2-sol)85%缓存左右",
    englishName: "GPT Standard (Full-Strength)",
    englishDescription:
      "Full-strength routing for gpt-6.3-astra, gpt-6-astra, gpt-6.1-sol, gpt-6.2-astra, and gpt-6.2-sol; ~85% cache hit rate.",
  },
  {
    sourceName: "GPT-Pro不降智",
    sourceDescription:
      "GPT-Pro(不降智包括gpt-6.3-astra，gpt-6-astra，gpt-6.1-sol，gpt-6.1-terra，gpt-6.2-astra，gpt-6.2-sol)88%缓存左右",
    englishName: "GPT Pro (Full-Strength)",
    englishDescription:
      "Full-strength Pro pool for gpt-6.3-astra, gpt-6-astra, gpt-6.1-sol, gpt-6.1-terra, gpt-6.2-astra, and gpt-6.2-sol; ~88% cache hit rate.",
  },
  {
    sourceName: "GPT原生生图",
    sourceDescription:
      "原生4K，按张独立计费 0.15 额度/张（约 ¥0.15/张），支持 1K/2K/4K 全尺寸，稳定渠道。",
    englishName: "GPT Native Image",
    englishDescription:
      "Native 4K, flat per-image billing at 0.15 credits/image (~¥0.15/image). Supports 1K/2K/4K on a stable route.",
  },
  {
    sourceName: "GPT原生生图",
    sourceDescription:
      "原生4K，按张独立计费 0.15 额度/张，支持 1K/2K/4K 全尺寸，稳定渠道。",
    englishName: "GPT Native Image",
    englishDescription:
      "Native 4K, flat per-image billing at 0.15 credits/image. Supports 1K/2K/4K on a stable route.",
  },
  {
    sourceName: "GPT生图-特惠渠道-5分每张",
    sourceDescription:
      "按张固定扣费：0.05 额度/张（约合 ¥0.05/张），支持 1K/2K/4K 全尺寸。",
    englishName: "GPT Image Saver (¥0.05/img)",
    englishDescription:
      "Fixed per-image billing: 0.05 credits/image (~¥0.05/image). Supports 1K/2K/4K.",
  },
  {
    sourceName: "GPT生图-特惠渠道",
    sourceDescription: "按张固定扣费：0.05 额度/张，支持 1K/2K/4K 全尺寸。",
    englishName: "GPT Image Saver",
    englishDescription:
      "Fixed per-image billing: 0.05 credits/image. Supports 1K/2K/4K.",
  },
  {
    sourceName: "Grok-Ultra",
    sourceDescription:
      "Grok Ultra 渠道（0.20 倍率），适合实时信息问答与多轮推理任务。",
    englishName: "Grok Ultra",
    englishDescription:
      "Grok Ultra route (0.20x rate) for real-time Q&A and multi-turn reasoning.",
  },
  {
    sourceName: "GPT--不降智(原企业级)",
    sourceDescription:
      "GPT 企业级稳定池（约 90% 缓存命中），覆盖 gpt-6.3-astra、gpt-6-astra、gpt-6.1-sol、gpt-6.1-terra、gpt-6.2-astra、gpt-6.2-sol。",
    englishName: "GPT Full-Strength (Enterprise Pool)",
    englishDescription:
      "Enterprise-grade stable pool (~90% cache hit rate) covering gpt-6.3-astra, gpt-6-astra, gpt-6.1-sol, gpt-6.1-terra, gpt-6.2-astra, and gpt-6.2-sol.",
  },
  {
    sourceName: "GPT · 不降智(原企业级)",
    sourceDescription:
      "GPT 企业级稳定池（约 90% 缓存命中），覆盖 gpt-6.3-astra、gpt-6-astra、gpt-6.1-sol、gpt-6.1-terra、gpt-6.2-astra、gpt-6.2-sol。",
    englishName: "GPT Full-Strength (Enterprise Pool)",
    englishDescription:
      "Enterprise-grade stable pool (~90% cache hit rate) covering gpt-6.3-astra, gpt-6-astra, gpt-6.1-sol, gpt-6.1-terra, gpt-6.2-astra, and gpt-6.2-sol.",
  },
  {
    sourceName: "GPT-不降智-强制免费UltraFast",
    sourceDescription:
      "含免费 UltraFast 加速（约 90% 缓存命中），覆盖 gpt-6.3-astra、gpt-6-astra、gpt-6.1-sol、gpt-6.1-terra、gpt-6.2-astra、gpt-6.2-sol；6.3 模型默认启用免费 Fast。",
    englishName: "GPT Full-Strength · Free UltraFast",
    englishDescription:
      "Includes free UltraFast acceleration (~90% cache hit rate) for gpt-6.3-astra, gpt-6-astra, gpt-6.1-sol, gpt-6.1-terra, gpt-6.2-astra, and gpt-6.2-sol; free Fast enabled by default on 6.3.",
  },
  {
    sourceName: "Gemini-Pro(支持并且包括生图)",
    sourceDescription:
      "Gemini Pro 稳定渠道，支持日常对话、长上下文分析及图片生成。",
    englishName: "Gemini Pro (Chat & Image)",
    englishDescription:
      "Stable Gemini Pro route for daily chat, long-context analysis, and image generation.",
  },
  {
    sourceName: "CC-kiro-AWS-高智商",
    sourceDescription:
      "Claude AWS 高质量编程渠道（0.45 倍率），推荐用于 Claude Code 复杂代码任务。",
    englishName: "CC Kiro AWS · High-IQ",
    englishDescription:
      "High-quality Claude AWS coding route (0.45x rate), recommended for complex Claude Code tasks.",
  },
  {
    sourceName: "Gemini-Ultra",
    sourceDescription:
      "Gemini Ultra 高级渠道（0.60 倍率），适合高难度推理与多模态任务。",
    englishName: "Gemini Ultra",
    englishDescription:
      "Premium Gemini Ultra route (0.60x rate) for demanding reasoning and multimodal tasks.",
  },
  {
    sourceName: "Gemini-Ultra--高缓存90%",
    sourceDescription:
      "Gemini Ultra 高缓存通道（约 90% 缓存命中），适合多轮长上下文对话与文档分析。",
    englishName: "Gemini Ultra · 90% Cache",
    englishDescription:
      "High-cache Gemini Ultra route (~90% cache hit rate) for long multi-turn chats and document analysis.",
  },
  {
    sourceName: "Gemini-Ultra · 高缓存90%",
    sourceDescription:
      "Gemini Ultra 高缓存通道（约 90% 缓存命中），适合多轮长上下文对话与文档分析。",
    englishName: "Gemini Ultra · 90% Cache",
    englishDescription:
      "High-cache Gemini Ultra route (~90% cache hit rate) for long multi-turn chats and document analysis.",
  },
  {
    sourceName: "Claude-Max",
    sourceDescription:
      "Claude-Max 满血原生号池，稳定高智商推理与长上下文编码。",
    englishName: "Claude Max",
    englishDescription:
      "Full-strength native Claude Max pool for reliable high-IQ reasoning and long-context coding.",
  },
];

const groupNameTranslations = new Map<string, string>();
for (const entry of personalizedGroupTranslations) {
  if (!groupNameTranslations.has(entry.sourceName)) {
    groupNameTranslations.set(entry.sourceName, entry.englishName);
  }
  const normalized = normalizePlazaLabel(entry.sourceName);
  if (normalized && !groupNameTranslations.has(normalized)) {
    groupNameTranslations.set(normalized, entry.englishName);
  }
}

export function localizeGroupName(name: string, locale?: string): string {
  if (!isEnglish(locale)) return name;
  return (
    groupNameTranslations.get(name) ??
    groupNameTranslations.get(normalizePlazaLabel(name)) ??
    name
  );
}

export function localizeGroupCopy<T extends GroupCopy>(
  group: T,
  locale?: string,
): GroupCopy {
  if (!isEnglish(locale)) {
    return { name: group.name, description: group.description };
  }

  const description = group.description?.trim() ? group.description : null;
  const translation = personalizedGroupTranslations.find(
    (entry) =>
      entry.sourceName === group.name &&
      entry.sourceDescription === description,
  );
  if (translation) {
    return {
      name: translation.englishName,
      description:
        translation.englishDescription ??
        (typeof group.description === "string" ? "" : null),
    };
  }

  const translatedName = localizeGroupName(group.name, locale);
  if (translatedName !== group.name) {
    return { name: translatedName, description: group.description };
  }
  return { name: group.name, description: group.description };
}

/** Normalize customer-facing copy only. Preserve configured prices and group identity. */
export function displayGroup<
  T extends GroupCopy & {
    imageRateIndependent?: boolean;
    image_rate_independent?: boolean;
  },
>(group: T, locale?: string): T {
  const localized = locale ? localizeGroupCopy(group, locale) : group;
  let name = normalizePlazaLabel(localized.name);
  let description =
    typeof group.description === "string"
      ? (localized.description ?? "")
      : localized.description;
  const imageIndependent = isImageRateIndependent(group);
  if (description) {
    // Deduplicate accidental consecutive duplicate model tokens (e.g. "gpt-6.2-sol，gpt-6.2-sol")
    description = description.replace(
      /\b([a-z0-9]+(?:[._-][a-z0-9]+)+)(\s*[，,、/]\s*\1)+\b/gi,
      "$1",
    );
    if (imageIndependent) {
      const stripped = description.replace(
        /(额度\/张)（约合?\s*[¥￥]\d+(?:\.\d+)?\/张）/g,
        "$1",
      );
      if (stripped !== description) {
        description = stripped;
        name = name.replace(/-\d+分每张$/, "");
      }
    }
    description = normalizePlazaLabel(description);
  }
  if (imageIndependent) {
    name = formatPlazaGroupName({ name, imageRateIndependent: true }, locale);
  }
  if (description === group.description && name === group.name) return group;
  return { ...group, description, name };
}

/** Localize exact raw copy before plaza label formatting (safe fallback when description is absent). */
export function formatLocalizedGroupName(
  group: GroupDisplayInput | string | null | undefined,
  locale?: string,
): string {
  if (!group) return "";
  if (typeof group === "string") {
    return formatPlazaGroupName(
      { name: localizeGroupName(group, locale) },
      locale,
    );
  }
  const rawName = group.name ?? "";
  if (!rawName.trim()) return "";
  const localizedName =
    group.description !== undefined
      ? localizeGroupCopy(
          { name: rawName, description: group.description },
          locale,
        ).name
      : localizeGroupName(rawName, locale);
  return formatPlazaGroupName(
    {
      name: localizedName,
      imageRateIndependent: isImageRateIndependent(group),
    },
    locale,
  );
}

/** Localize & clean group description for display (returns empty string when absent). */
export function formatLocalizedGroupDescription(
  group: GroupDisplayInput | null | undefined,
  locale?: string,
): string {
  if (!group?.description) return "";
  const displayed = displayGroup(
    {
      name: group.name ?? "",
      description: group.description,
      imageRateIndependent: isImageRateIndependent(group),
    },
    locale,
  );
  return displayed.description ?? "";
}

/** Localize exact raw copy first, then apply display-only normalization while preserving rawName for bilingual search. */
export function preparePlazaGroup<
  T extends GroupCopy & {
    imageRateIndependent?: boolean;
    image_rate_independent?: boolean;
    rawName?: string;
  },
>(group: T, locale?: string): T {
  const rawName = group.rawName ?? group.name;
  const displayed = displayGroup(group, locale);
  if (displayed === group && group.rawName) return group;
  return { ...displayed, rawName };
}

/** Match search needle against both raw group copy and localized/formatted display copy. */
export function groupSearchHaystack(
  group: GroupDisplayInput & { rawName?: string },
  locale?: string,
): string {
  const rawName = group.rawName ?? group.name ?? "";
  const rawDesc = group.description ?? "";
  const localizedName = formatLocalizedGroupName(group, locale);
  const localizedDesc = formatLocalizedGroupDescription(group, locale);
  const enName = formatLocalizedGroupName(group, "en");
  return `${rawName} ${rawDesc} ${localizedName} ${localizedDesc} ${enName}`.toLowerCase();
}
