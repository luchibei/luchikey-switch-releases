/**
 * LuchiKey 版语言包运行时核心（纯规则与合并逻辑，不含任何词典文案数据）。
 *
 * 运行时代码（`src/i18n/index.ts` 等）只依赖这里，各语言词典通过
 * `virtual:luchikey-brand-locale/<lang>` 按需分包加载，避免把全部 3 套词典打进首屏。
 * 完整词典聚合对象仍由 `src/i18n/brand.ts` 导出供 Vitest 单测和构建期插件读取。
 */

/** 品牌名：标题、侧栏、托盘这些要露出名字的地方用它（改版前是「LuchiKey Switch」）。 */
export const BRAND_NAME = "LuchiKey";

/**
 * 行文里怎么称呼本应用。中转站（服务、供应商卡片）也叫 LuchiKey，句子里直接写品牌名会分不清
 * 说的是哪个：「LuchiKey 读取本机的会话记录」「请求不再经过 LuchiKey」读起来像是在说中转站。
 * 所以中文行文里一律写「本应用」，要露品牌名的几处（`app.title` 等）在下面的文案里单独写。
 * 其他语言保持品牌名；英文里有歧义的几句见 `ENGLISH_APP_WORDING`。
 */
const APP_NAME_IN_TEXT: Readonly<Record<string, string>> = {
  zh: "本应用",
  "zh-TW": "本應用程式",
};

type BrandRule = readonly [RegExp, string];

// 数据目录。标识符不能动：`.cc-switch-official` 这类带后缀的，和
// `model_providers.cc-switch` 这类前面紧跟字母数字的（TOML 键路径，Codex 的 provider id）
const DATA_DIR_RULE: BrandRule = [
  /(?<![\w])\.cc-switch(?![-\w])/g, // luchikey-rebrand: keep
  ".luchikey-switch",
];

const BRAND_RULES_CACHE = new Map<string, BrandRule[]>();

function brandRules(language?: string): BrandRule[] {
  const key = language ?? "";
  const cached = BRAND_RULES_CACHE.get(key);
  if (cached) return cached;

  const inText = language ? APP_NAME_IN_TEXT[language] : undefined;
  const rules: BrandRule[] = [
    DATA_DIR_RULE,
    [/\bcc-switch\.exe\b/g, "luchikey-switch.exe"],
    [/\bmy-cc-switch-bucket\b/g, "my-luchikey-bucket"],
    [/\bcc-switch-\{\{key\}\}/g, "luchikey-{{key}}"],
    [/\bdl\.ccswitch\.io\b/g, "static.luchikey.com/luchikey-switch"], // luchikey-rebrand: keep
    // 土耳其语的格词尾随前一个词的末音变化：接在 Switch 后面是 'te / 'ten / 'teki / 'yi，
    // 接在 LuchiKey 后面要写 'de / 'den / 'deki / 'i
    ...(language === "tr"
      ? ([
          [/CC Switch(['’])te/g, `${BRAND_NAME}$1de`], // luchikey-rebrand: keep
          [/CC Switch(['’])yi/g, `${BRAND_NAME}$1i`], // luchikey-rebrand: keep
        ] as BrandRule[])
      : []),
    // 中文里应用名和两边的汉字之间各有一个空格（「欢迎使用 CC Switch」「CC Switch 读取…」），
    // 换成中文词后去掉；挨着的不是汉字（如「设置 · CC Switch 有新版本」的间隔号）就留着
    ...(inText
      ? ([
          [
            /(?<=[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]) CC Switch/g, // luchikey-rebrand: keep
            "CC Switch", // luchikey-rebrand: keep
          ],
          [
            /CC Switch (?=[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef])/g, // luchikey-rebrand: keep
            "CC Switch", // luchikey-rebrand: keep
          ],
          [/CC Switch/g, inText], // luchikey-rebrand: keep
        ] as BrandRule[])
      : ([[/CC Switch/g, BRAND_NAME]] as BrandRule[])), // luchikey-rebrand: keep
    // 带连字符的写法在语言包里只有德语的复合词用（CC-Switch-Ordner），也是界面文案。
    // （源码里的 `CC-Switch` 是 User-Agent、日志标签，由 rebrand.mjs 换成 `LuchiKey-Switch`。）
    [/CC-Switch/g, BRAND_NAME], // luchikey-rebrand: keep
  ];
  BRAND_RULES_CACHE.set(key, rules);
  return rules;
}

const BRAND_FAST_HINT = /(?:cc[-\s]?switch|dl\.ccswitch\.io)/i; // luchikey-rebrand: keep

const BRAND_RESOURCES_CACHE = new Map<string, WeakMap<object, unknown>>();

/**
 * 把一段文案里的上游应用名、数据目录名换成本版本的。`language` 是这段文案的界面语言，
 * 不给时按品牌名换（源码里写死的字符串、测试用）。
 */
export function brandText(text: string, language?: string): string {
  if (!BRAND_FAST_HINT.test(text)) return text;
  return brandRules(language).reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    text,
  );
}

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** 递归改写语言包里的所有字符串，返回新对象，不改原对象。 */
export function brandResources<T>(value: T, language?: string): T {
  const cacheKey = language ?? "";
  if (value && typeof value === "object") {
    const cached = BRAND_RESOURCES_CACHE.get(cacheKey)?.get(
      value as unknown as object,
    );
    if (cached !== undefined) return cached as T;
  }
  const walk = (node: Json): Json => {
    if (typeof node === "string") return brandText(node, language);
    if (Array.isArray(node)) {
      let changed = false;
      const next = node.map((item) => {
        const mapped = walk(item);
        if (mapped !== item) changed = true;
        return mapped;
      });
      return changed ? next : node;
    }
    if (node && typeof node === "object") {
      let changed = false;
      const entries = Object.entries(node);
      const next: { [key: string]: Json } = {};
      for (const [key, child] of entries) {
        const mapped = walk(child);
        if (mapped !== child) changed = true;
        next[key] = mapped;
      }
      return changed ? next : node;
    }
    return node;
  };
  const result = walk(value as Json) as T;
  if (value && typeof value === "object") {
    let bucket = BRAND_RESOURCES_CACHE.get(cacheKey);
    if (!bucket) {
      bucket = new WeakMap<object, unknown>();
      BRAND_RESOURCES_CACHE.set(cacheKey, bucket);
    }
    bucket.set(value as unknown as object, result);
  }
  return result;
}

export type Messages = { [key: string]: string | Messages };

export interface BrandLocalePayload {
  overlay: Messages;
  wording?: Messages;
}

const UNSAFE_MERGE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const isPlainRecord = (value: unknown): value is Messages =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function mergeMessages(base: Messages, extra: Messages): Messages {
  const merged: Messages = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    if (UNSAFE_MERGE_KEYS.has(key)) continue;
    const current = Object.prototype.hasOwnProperty.call(merged, key)
      ? merged[key]
      : undefined;
    merged[key] =
      isPlainRecord(value) && isPlainRecord(current)
        ? mergeMessages(current, value)
        : value;
  }
  return merged;
}

/**
 * 把单个语言的品牌覆盖与行文消歧叠加到改写后的上游语言包上。
 */
export function applyBrandOverlay<T extends object>(
  language: string,
  upstream: T,
  overlay: Messages,
  wording?: Messages,
): T {
  const branded = brandResources(upstream, language) as unknown as Messages;
  const merged = mergeMessages(branded, overlay);
  return (wording ? mergeMessages(merged, wording) : merged) as unknown as T;
}
