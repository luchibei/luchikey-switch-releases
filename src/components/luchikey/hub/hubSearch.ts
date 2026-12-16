import type { HubContext, HubFeature } from "./hubTypes";

/**
 * 当前能看到哪些入口：网关关掉的功能不显示；没登录时要账号的不显示，「登录」排在最前；
 * 登录了「登录」不显示。快捷搜索才有的（切换主题）由 includePaletteOnly 决定。
 */
export function visibleFeatures(
  features: readonly HubFeature[],
  context: HubContext,
  { includePaletteOnly = false }: { includePaletteOnly?: boolean } = {},
): HubFeature[] {
  const visible = features.filter((feature) => {
    if (feature.paletteOnly && !includePaletteOnly) return false;
    if (feature.flag && context.flags[feature.flag] !== true) return false;
    if (feature.access === "account") return context.signedIn;
    if (feature.access === "signedOut") return !context.signedIn;
    return true;
  });
  // 没登录时「登录」放在第一个（各组内的先后不变）
  const signIn = visible.filter((feature) => feature.access === "signedOut");
  const rest = visible.filter((feature) => feature.access !== "signedOut");
  return [...signIn, ...rest];
}

/** 搜索用的文字：小写、连续空白（含全角空格，\s 认得）并成一个半角空格 */
export function normalizeSearch(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/** 搜索文字里每个词（空格分开）都出现在名字、说明或搜索词里才算匹配；空搜索都匹配 */
export function matchesSearch(haystack: string, query: string): boolean {
  const tokens = normalizeSearch(query).split(" ").filter(Boolean);
  if (tokens.length === 0) return true;
  const target = normalizeSearch(haystack);
  return tokens.every((token) => target.includes(token));
}

/** 一个入口可被搜到的全部文字 */
export function searchTextOf(
  feature: HubFeature,
  label: string,
  hint: string,
): string {
  return [label, hint, feature.id, ...feature.keywords].join(" ");
}

/* ── 最近用过（快捷搜索里排在最前）───────────────────────────────── */

const RECENT_STORAGE_KEY = "luchikey.hub.recent";
const RECENT_MAX = 5;

/** 读最近用过的入口 id（存的东西不认识就当没有） */
export function readRecentFeatures(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((id): id is string => typeof id === "string")
      .slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

/** 记下刚用过的入口（放到最前，去重，最多 5 个）；存不了（隐私模式等）就算了 */
export function rememberRecentFeature(id: string): string[] {
  const next = [id, ...readRecentFeatures().filter((item) => item !== id)];
  const trimmed = next.slice(0, RECENT_MAX);
  try {
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // 存不下只是下次不排在前面，不影响打开
  }
  return trimmed;
}
