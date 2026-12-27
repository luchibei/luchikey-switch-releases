/**
 * LuchiKey 版的核心动作：用一把 API Key 配好中转站，以及在中转站和官方账号之间切换。
 *
 * 全部建立在上游已有的命令上（新增、更新、切换供应商），不绕过上游的写入引擎：
 * 配置文件怎么改、官方登录怎么保留、Codex 会话怎么归组，都由它负责。
 */
import { providersApi, settingsApi } from "@/lib/api";
import { reportFrontendError } from "@/lib/frontendLogger";
import { proxyApi } from "@/lib/api/proxy";
import type { CodexHistorySplitHint, SwitchResult } from "@/lib/api/providers";
import { fetchModelsForConfig } from "@/lib/api/model-fetch";
import type {
  ClaudeDesktopModelRoute,
  ClaudeStackModel,
  Provider,
  ProviderMeta,
} from "@/types";
import type { RouteSwitchResult } from "@/types/proxy";
import {
  EDITION,
  OFFICIAL_PROVIDER_IDS,
  RELAY_APPS,
  RELAY_ORIGINS,
  RELAY_DEFAULT_MODELS,
  RELAY_PROVIDER_IDS,
  buildRelayCodexConfig,
  buildRelayProvider,
  codexContextWindow,
  codexRelayBaseUrl,
  mapEditionUrlForHost,
  type RelayAppId,
  type RelayModelChoice,
} from "@/config/edition";
import { isOfficialAccount } from "@/utils/providerCapabilities";
import {
  extractCodexBaseUrl,
  extractCodexModelName,
  extractCodexTopLevelString,
  isCodexImageExtensionEnabled,
  mapCodexModelCatalogUrl,
  removeCodexTopLevelField,
  setCodexBaseUrl,
  setCodexImageExtension,
  setCodexModelName,
  setCodexTopLevelInt,
  setCodexTopLevelString,
  updateCodexExperimentalBearerToken,
} from "@/utils/codexConfigUtils";
import { buildRelayCodexCatalogUrl } from "@/utils/codexRelayCatalog";
import { relayCatalogUrl } from "@/config/relayOrigins";
import { extractErrorMessage } from "@/utils/errorUtils";
import {
  getPreferredRelayOrigin,
  getRawPreferredRelayOrigin,
  resetPreferredRelayOriginForTests,
  setPreferredRelayOrigin,
} from "./preferredRelayOrigin";

export {
  getPreferredRelayOrigin,
  resetPreferredRelayOriginForTests,
  setPreferredRelayOrigin,
};

export type RelayMode = "relay" | "official" | "other" | "none";

function originOf(url: unknown): string | null {
  if (typeof url !== "string" || !url.trim()) return null;
  try {
    return new URL(url.trim()).origin;
  } catch {
    return null;
  }
}

/** 卡片配置里的请求地址（三个工具各自存的位置不同）。 */
export function providerBaseUrl(
  appId: RelayAppId,
  provider: Pick<Provider, "settingsConfig">,
): string | undefined {
  const settings = provider.settingsConfig ?? {};
  switch (appId) {
    case "claude":
    case "claude-desktop":
      return settings.env?.ANTHROPIC_BASE_URL;
    case "codex":
      return typeof settings.config === "string"
        ? extractCodexBaseUrl(settings.config)
        : undefined;
    case "gemini":
      return settings.env?.GOOGLE_GEMINI_BASE_URL;
  }
}

const RELAY_ORIGIN_SET = new Set(
  RELAY_ORIGINS.map((url) => new URL(url).origin),
);

/** 地址是不是中转站的（同源，路径不限，比如 `/antigravity` 分组入口也算）。 */
function isRelayUrl(url: unknown): boolean {
  const origin = originOf(url);
  return origin !== null && RELAY_ORIGIN_SET.has(origin);
}

/**
 * 结合分组路径（如 `/antigravity`）与本次验证命中的中转站域（`.com` 或回退 `.cn`）
 * 计算最终写入配置的基础地址。
 */
export function resolveEffectiveRelayBaseUrl(
  baseUrl?: string,
  relayOrigin?: string,
): string | undefined {
  const normalizedOrigin = relayOrigin?.trim();
  if (!normalizedOrigin) return baseUrl;
  const trimmedBase = baseUrl?.trim();
  if (trimmedBase) {
    return mapEditionUrlForHost(trimmedBase, normalizedOrigin);
  }
  return normalizedOrigin;
}

/**
 * 这张卡是不是指向中转站：地址是中转站的（一键配置建的、手动加的、链接导入的）。一键配置建的
 * 固定 id 卡还没写地址时也算；用户把它改成了别家的地址（包括写不全、解析不了的地址）就不算了。
 */
export function isRelayProvider(
  appId: RelayAppId,
  provider: Pick<Provider, "id" | "settingsConfig">,
): boolean {
  const baseUrl = providerBaseUrl(appId, provider);
  if (typeof baseUrl === "string" && baseUrl.trim()) return isRelayUrl(baseUrl);
  return provider.id === RELAY_PROVIDER_IDS[appId];
}

/** 切到中转站时用哪张卡：优先一键配置建的那张，其次列表里第一张指向中转站的。 */
export function findRelayProvider(
  appId: RelayAppId,
  providers: Record<string, Provider>,
): Provider | undefined {
  const fixed = providers[RELAY_PROVIDER_IDS[appId]];
  if (fixed && isRelayProvider(appId, fixed)) return fixed;
  return Object.values(providers).find((provider) =>
    isRelayProvider(appId, provider),
  );
}

/** 切回官方时用哪张卡：优先后端建的官方卡，其次列表里第一张官方账号卡。 */
export function findOfficialProvider(
  appId: RelayAppId,
  providers: Record<string, Provider>,
): Provider | undefined {
  const seeded = providers[OFFICIAL_PROVIDER_IDS[appId]];
  if (seeded && isOfficialAccount(appId, seeded)) return seeded;
  return Object.values(providers).find((provider) =>
    isOfficialAccount(appId, provider),
  );
}

/** 当前在用的是中转站、官方账号还是别的。 */
export function relayModeOf(
  appId: RelayAppId,
  providers: Record<string, Provider>,
  currentProviderId: string | null | undefined,
): RelayMode {
  const current = currentProviderId ? providers[currentProviderId] : undefined;
  if (!current) return "none";
  if (isRelayProvider(appId, current)) return "relay";
  if (isOfficialAccount(appId, current)) return "official";
  return "other";
}

/** 官方卡被删掉时按后端种子（`providers_seed.rs`）的内容补一张。 */
export function buildOfficialProvider(
  appId: RelayAppId,
  now: number = Date.now(),
): Provider {
  const base = { category: "official" as const, createdAt: now };
  switch (appId) {
    case "claude":
      return {
        ...base,
        id: OFFICIAL_PROVIDER_IDS.claude,
        name: "Claude Official",
        websiteUrl: "https://www.anthropic.com/claude-code",
        settingsConfig: { env: {} },
        icon: "anthropic",
        iconColor: "#D4915D",
      };
    case "claude-desktop":
      return {
        ...base,
        id: OFFICIAL_PROVIDER_IDS["claude-desktop"],
        name: "Claude Desktop Official",
        websiteUrl: "https://claude.com/download",
        settingsConfig: { env: {} },
        icon: "anthropic",
        iconColor: "#D4915D",
      };
    case "codex":
      return {
        ...base,
        id: OFFICIAL_PROVIDER_IDS.codex,
        name: "OpenAI Official",
        websiteUrl: "https://chatgpt.com/codex",
        settingsConfig: { auth: {}, config: "" },
        icon: "openai",
        iconColor: "#00A67E",
      };
    case "gemini":
      return {
        ...base,
        id: OFFICIAL_PROVIDER_IDS.gemini,
        name: "Google Official",
        websiteUrl: "https://ai.google.dev/",
        settingsConfig: { env: {}, config: {} },
        icon: "gemini",
        iconColor: "#4285F4",
      };
  }
}

/** 卡片上现在用的模型（Claude Code 的模型由 Claude Code 自己挑，返回 undefined）。 */
export function currentRelayModel(
  appId: RelayAppId,
  settingsConfig: Record<string, any>,
): string | undefined {
  const settings = settingsConfig ?? {};
  if (appId === "codex") {
    return typeof settings.config === "string"
      ? extractCodexModelName(settings.config)
      : undefined;
  }
  if (appId === "gemini") return settings.env?.GEMINI_MODEL;
  return undefined;
}

/** 判断 `model_catalog_url` 是否为 Switch 管理的 LuchiKey 中转站目录地址（仅含 `format=codex` / 可选 `model`）。 */
function isManagedRelayCatalogUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const expectedBase = relayCatalogUrl(`${parsed.origin}/v1`);
    if (
      !expectedBase ||
      `${parsed.origin}${parsed.pathname}` !== expectedBase
    ) {
      return false;
    }
    if (parsed.hash) return false;
    const keys = [...parsed.searchParams.keys()];
    if (keys.length === 0) return true;
    return (
      parsed.searchParams.getAll("format").length === 1 &&
      parsed.searchParams.get("format") === "codex" &&
      parsed.searchParams.getAll("model").length <= 1 &&
      keys.every((key) => key === "format" || key === "model")
    );
  } catch {
    return false;
  }
}

/** 清理或同步 LuchiKey Codex 配置里已管理的 `model_catalog_url`（避免换模/换 Key 残留旧 `?model=`）。 */
function normalizeManagedRelayCatalogUrl(
  config: string,
  model: string,
  targetOrigin?: string | null,
  pinCatalogModel?: boolean,
): string {
  return mapCodexModelCatalogUrl(config, (url) => {
    if (!isRelayUrl(url)) return undefined;
    const remapped = targetOrigin
      ? mapEditionUrlForHost(url, targetOrigin)
      : url;
    if (!isManagedRelayCatalogUrl(remapped)) {
      return remapped;
    }
    const origin = originOf(remapped);
    if (!origin) return remapped;
    return (
      buildRelayCodexCatalogUrl(`${origin}/v1`, model, {
        pinModel: pinCatalogModel,
      }) ?? remapped
    );
  });
}

/**
 * Codex 卡换模型（`relay.ts` 与首页快切 `toolQuickActions.ts` 共享）：
 * - 替换顶层 `model`
 * - 同步调整 `model_context_window`
 * - 若存在旧 `review_model` 且与旧 `model` 一致（或不在新 Key 允许列表内），同步更新为新 `model`
 * - 清理或更新 LuchiKey `model_catalog_url` 上残留的旧 `?model=` 参数
 */
export function withCodexModel(
  config: string,
  model: string,
  options: {
    allowedCodexModels?: readonly string[];
    pinCatalogModel?: boolean;
  } = {},
): string {
  const oldModel = extractCodexModelName(config);
  const existingReviewModel = extractCodexTopLevelString(
    config,
    "review_model",
  );
  let next = setCodexModelName(config, model);
  const window = codexContextWindow(model);
  next = window
    ? setCodexTopLevelInt(next, "model_context_window", window)
    : removeCodexTopLevelField(next, "model_context_window");
  if (
    existingReviewModel &&
    ((oldModel && existingReviewModel === oldModel) ||
      (options.allowedCodexModels &&
        options.allowedCodexModels.length > 0 &&
        !options.allowedCodexModels.includes(existingReviewModel)))
  ) {
    next = setCodexTopLevelString(next, "review_model", model);
  }
  return normalizeManagedRelayCatalogUrl(
    next,
    model,
    undefined,
    options.pinCatalogModel,
  );
}

/**
 * 在已有的中转站卡片上换一把 Key，其余设置（用户自己加的字段等）原样保留。
 *
 * - 卡片的地址不是中转站的（用户把这张卡改到了别家）：改回中转站，免得把中转站的 Key 发给
 *   别的服务；
 * - `model`：要换成的模型（新 Key 的分组里没有卡片原来的模型时由调用方给出）。
 * - `baseUrl`：Claude Code、Gemini CLI 的请求地址。知道 Key 的分组时由调用方给出（Antigravity
 *   分组走 `/antigravity`，其余走根地址），不给时保留卡片原来的中转站地址。
 */
export function withRelayKey(
  appId: RelayAppId,
  settingsConfig: Record<string, any>,
  apiKey: string,
  options: {
    model?: string;
    baseUrl?: string;
    relayOrigin?: string;
    codexAllowImageGeneration?: boolean;
    allowedCodexModels?: readonly string[];
  } = {},
): Record<string, any> {
  const normalizedKey = apiKey.trim();
  const settings = settingsConfig ?? {};
  const targetOrigin = options.relayOrigin?.trim() || undefined;
  const relayUrl = (current: unknown) => {
    if (options.baseUrl) {
      return targetOrigin
        ? mapEditionUrlForHost(options.baseUrl, targetOrigin)
        : options.baseUrl;
    }
    if (isRelayUrl(current)) {
      return targetOrigin
        ? mapEditionUrlForHost(current as string, targetOrigin)
        : (current as string);
    }
    return targetOrigin
      ? mapEditionUrlForHost(EDITION.relayBaseUrl, targetOrigin)
      : EDITION.relayBaseUrl;
  };
  switch (appId) {
    case "claude-desktop": {
      const env = { ...(settings.env ?? {}) };
      // Claude Desktop 直连模式严格要求 ANTHROPIC_AUTH_TOKEN，不能沿用 ANTHROPIC_API_KEY
      delete env.ANTHROPIC_API_KEY;
      return {
        ...settings,
        env: {
          ...env,
          ANTHROPIC_BASE_URL: relayUrl(env.ANTHROPIC_BASE_URL),
          ANTHROPIC_AUTH_TOKEN: normalizedKey,
        },
      };
    }
    case "claude": {
      const env = { ...(settings.env ?? {}) };
      // 卡片原来用哪个变量放 Key 就还用哪个（优先非空），默认 ANTHROPIC_AUTH_TOKEN；并清除另一个避免残留旧 Key
      const hasToken =
        typeof env.ANTHROPIC_AUTH_TOKEN === "string" &&
        env.ANTHROPIC_AUTH_TOKEN.trim() !== "";
      const hasApiKey =
        typeof env.ANTHROPIC_API_KEY === "string" &&
        env.ANTHROPIC_API_KEY.trim() !== "";
      const useApiKey = hasApiKey
        ? !hasToken
        : "ANTHROPIC_API_KEY" in env && !("ANTHROPIC_AUTH_TOKEN" in env);
      const keyField = useApiKey ? "ANTHROPIC_API_KEY" : "ANTHROPIC_AUTH_TOKEN";
      const staleField = useApiKey
        ? "ANTHROPIC_AUTH_TOKEN"
        : "ANTHROPIC_API_KEY";
      delete env[staleField];
      return {
        ...settings,
        env: {
          ...env,
          ANTHROPIC_BASE_URL: relayUrl(env.ANTHROPIC_BASE_URL),
          [keyField]: normalizedKey,
        },
      };
    }
    case "codex": {
      const current =
        typeof settings.config === "string" ? settings.config : "";
      const model =
        options.model ??
        extractCodexModelName(current) ??
        RELAY_DEFAULT_MODELS.codex;
      const existingBaseUrl = extractCodexBaseUrl(current);
      const effectiveBaseOrigin =
        options.baseUrl?.trim() ||
        (targetOrigin && isRelayUrl(existingBaseUrl)
          ? mapEditionUrlForHost(existingBaseUrl!, targetOrigin)
          : targetOrigin);
      // 地址不是中转站的：整份换成中转站的配置（保留模型与目标域名）
      const base = isRelayUrl(existingBaseUrl)
        ? current
        : buildRelayCodexConfig(model, effectiveBaseOrigin, {
            allowImageGeneration: options.codexAllowImageGeneration,
          });
      let withModel =
        options.model && options.model !== extractCodexModelName(base)
          ? withCodexModel(base, options.model, {
              allowedCodexModels: options.allowedCodexModels,
            })
          : base;
      // 即使主模型未变，更换受限 Key 时也要清理不再允许的旧 `review_model`
      const existingReview = extractCodexTopLevelString(
        withModel,
        "review_model",
      );
      if (
        existingReview &&
        options.allowedCodexModels &&
        options.allowedCodexModels.length > 0 &&
        !options.allowedCodexModels.includes(existingReview)
      ) {
        withModel = setCodexTopLevelString(withModel, "review_model", model);
      }
      const withImage =
        options.codexAllowImageGeneration !== undefined
          ? setCodexImageExtension(withModel, options.codexAllowImageGeneration)
          : withModel;
      const codexBaseTarget = effectiveBaseOrigin?.trim()
        ? codexRelayBaseUrl(
            targetOrigin
              ? mapEditionUrlForHost(effectiveBaseOrigin, targetOrigin)
              : effectiveBaseOrigin,
          )
        : undefined;
      const withBase = codexBaseTarget
        ? setCodexBaseUrl(withImage, codexBaseTarget)
        : withImage;
      const catalogTargetOrigin =
        originOf(codexBaseTarget) ?? targetOrigin ?? originOf(existingBaseUrl);
      const withCatalog = normalizeManagedRelayCatalogUrl(
        withBase,
        model,
        catalogTargetOrigin,
      );
      return {
        ...settings,
        auth: { ...(settings.auth ?? {}), OPENAI_API_KEY: normalizedKey },
        // 链接导入的卡把 Key 也写在 config 里；有就一起换，没有不新增
        config: updateCodexExperimentalBearerToken(withCatalog, normalizedKey),
      };
    }
    case "gemini": {
      const env = { ...(settings.env ?? {}) };
      return {
        ...settings,
        env: {
          ...env,
          GOOGLE_GEMINI_BASE_URL: relayUrl(env.GOOGLE_GEMINI_BASE_URL),
          GEMINI_API_KEY: normalizedKey,
          ...(options.model ? { GEMINI_MODEL: options.model } : {}),
        },
      };
    }
  }
}

// Claude 及标准 Claude Code 兼容模型前缀（DeepSeek / Kimi / MiniMax / GLM / Grok / Mistral / Qwen 等）
const CLAUDE_MODEL =
  /^(claude[-_.]|deepseek[-_.]|kimi[-_.]|moonshot[-_.]|minimax[-_.]|glm[-_.]|grok[-_.]|mistral[-_.]|qwen[-_.])/i;
// Claude Desktop 1.12603.1+ 直连模式安全模型校验（与后端 `is_claude_safe_model_id` 对齐）
const CLAUDE_SAFE_ONE_M_MARKER = "[1m]";
const CLAUDE_SAFE_ROLES = ["sonnet-", "opus-", "haiku-", "fable-"] as const;
const ONE_M_SUFFIX_RE = /\[1m\]$/i;
const DESKTOP_NEEDS_ROUTING_ERROR = "switch.desktop_needs_routing";

class RelayDesktopNeedsRoutingError extends Error {
  constructor() {
    super(DESKTOP_NEEDS_ROUTING_ERROR);
    this.name = "RelayDesktopNeedsRoutingError";
  }
}

function isClaudeSafeModelId(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  if (!normalized || normalized.includes(CLAUDE_SAFE_ONE_M_MARKER)) {
    return false;
  }
  const routeTail = normalized.startsWith("anthropic/claude-")
    ? normalized.slice("anthropic/claude-".length)
    : normalized.startsWith("claude-")
      ? normalized.slice("claude-".length)
      : "";
  return CLAUDE_SAFE_ROLES.some(
    (prefix) =>
      routeTail.startsWith(prefix) && routeTail.length > prefix.length,
  );
}

function areClaudeDesktopRoutesDirectSafe(
  routes?: Record<string, ClaudeDesktopModelRoute>,
): boolean {
  if (!routes) return true;
  const entries = Object.entries(routes);
  if (entries.length === 0) return true;
  return entries.every(([routeId, entry]) => {
    if (!isClaudeSafeModelId(routeId)) return false;
    const target = entry?.model?.trim();
    return !target || isClaudeSafeModelId(target);
  });
}

function areClaudeDesktopMetaDirectSafe(meta?: ProviderMeta): boolean {
  if (!meta) return true;
  if (meta.isFullUrl === true) return false;
  const apiFormat = meta.apiFormat?.trim();
  if (apiFormat && apiFormat !== "anthropic") return false;
  return areClaudeDesktopRoutesDirectSafe(meta.claudeDesktopModelRoutes);
}

function toClaudeStackModels(modelIds: readonly string[]): ClaudeStackModel[] {
  const result: ClaudeStackModel[] = [];
  for (const rawId of modelIds) {
    const trimmed = rawId.trim();
    if (!trimmed) continue;
    const oneM = ONE_M_SUFFIX_RE.test(trimmed);
    const model = trimmed.replace(ONE_M_SUFFIX_RE, "").trim();
    if (!model) continue;
    const existing = result.find((entry) => entry.model === model);
    if (existing) {
      if (oneM) existing.oneM = true;
      continue;
    }
    result.push({
      model,
      ...(oneM ? { oneM: true } : {}),
    });
  }
  return result;
}
// `chatgpt-*` 是 Chat Completions 的别名，不是 Codex 能用的 Responses 模型
const CODEX_MODEL = /^(gpt-|o\d|codex)/i;
const GEMINI_MODEL = /^gemini[-_.]/i;
// 图片、向量、语音这类模型不能给命令行工具当对话模型
const NOT_A_CHAT_MODEL =
  /(image|imagen|embedding|tts|audio|veo|video|realtime|transcribe)/i;

export interface RelayKeyCapabilities {
  /** 这把 Key 的模型列表里，看得出支持的工具 */
  apps: RelayAppId[];
  /** 建卡片时用的模型：默认模型在列表里就用默认的，否则用列表里版本最新的 */
  models: RelayModelChoice;
  /** 这把 Key 能用的 Codex、Gemini 及 Claude 模型（换 Key 与聚合模式候选） */
  catalog: { codex: string[]; gemini: string[]; claude?: string[] };
  /** 这把 Key 返回的可用对话模型总数（含 Claude 等不枚举到 catalog 的模型） */
  chatModelCount: number;
}

/** 默认模型在列表里就用它，否则用版本号最大的（按数字比较：gpt-6.10 排在 gpt-6.9 前面）。 */
function pickRelayModel(
  candidates: string[],
  preferred: string,
): string | undefined {
  if (candidates.length === 0) return undefined;
  if (candidates.includes(preferred)) return preferred;
  return [...candidates].sort((a, b) =>
    b.localeCompare(a, "en", { numeric: true }),
  )[0];
}

/**
 * 按模型名判断一把 Key 能给哪些工具用。中转站的 Key 绑在分组上，一个分组通常只有一类
 * 模型（Claude、GPT 或 Gemini），组合分组会同时有几类。
 */
export function classifyRelayModels(modelIds: string[]): RelayKeyCapabilities {
  const chatModels = modelIds
    .map((id) => id.trim())
    .filter((id) => id && !NOT_A_CHAT_MODEL.test(id));
  const codexModels = chatModels.filter((id) => CODEX_MODEL.test(id));
  const geminiModels = chatModels.filter((id) => GEMINI_MODEL.test(id));
  const claudeModels = Array.from(
    new Set(chatModels.filter((id) => CLAUDE_MODEL.test(id))),
  );
  const hasClaude = claudeModels.length > 0;

  const apps = RELAY_APPS.filter((app) =>
    app === "claude" || app === "claude-desktop"
      ? hasClaude
      : app === "codex"
        ? codexModels.length > 0
        : geminiModels.length > 0,
  );
  const codex = pickRelayModel(codexModels, RELAY_DEFAULT_MODELS.codex);
  const gemini = pickRelayModel(geminiModels, RELAY_DEFAULT_MODELS.gemini);
  return {
    apps,
    models: {
      ...(codex ? { codex } : {}),
      ...(gemini ? { gemini } : {}),
    },
    catalog: {
      codex: codexModels,
      gemini: geminiModels,
      ...(claudeModels.length > 0 ? { claude: claudeModels } : {}),
    },
    chatModelCount: chatModels.length,
  };
}

export type RelayKeyCheck =
  | ({ status: "ok"; relayOrigin?: string } & RelayKeyCapabilities)
  | { status: "invalid" }
  | {
      status: "rejected";
      httpStatus?: 402 | 403 | 429;
      message: string;
    }
  | { status: "error"; message: string };

const INVALID_KEY = /\b401\b|invalid[_ ]api[_ ]key/i;
const PAYMENT_REQUIRED_KEY =
  /\b402\b|insufficient[_ ]balance|payment[_ ]required/i;
const FORBIDDEN_KEY =
  /\b403\b|api[_ ]key[_ ](?:expired|disabled|quota[_ ]exhausted)|ip[_ ]not[_ ]allowed|group[_ ]not[_ ]allowed|forbidden/i;
const RATE_LIMITED_KEY = /\b429\b|too many requests|rate[_ ]?limit/i;

/** 将 `checkRelayKey` 失败结果转为友好本地化文案（避免向用户透出原始 Rust / TCP / HTTP 英文报错）。 */
export function formatRelayKeyCheckError(
  t: (key: string, options?: Record<string, unknown>) => string,
  check: Exclude<RelayKeyCheck, { status: "ok" }>,
): string {
  if (check.status === "invalid") {
    return t("luchikey.tools.connectionInvalid");
  }
  if (check.status === "rejected") {
    if (check.httpStatus === 402) {
      return t("luchikey.relayFlows.paymentRequiredKey", {
        defaultValue: "账户余额不足（HTTP 402），请充值后再试。",
      });
    }
    if (check.httpStatus === 429) {
      return t("luchikey.relayFlows.rateLimitedKey", {
        defaultValue: "请求过于频繁（HTTP 429），请稍后再试。",
      });
    }
    if (check.httpStatus === 403) {
      return t("luchikey.relayFlows.forbiddenKey", {
        defaultValue:
          "这把 Key 暂无权限（HTTP 403，可能已停用、过期、超额或受限）。",
      });
    }
  }
  return t("luchikey.tools.connectionNetworkFailed", {
    defaultValue: "暂时连不上中转站，请检查网络或代理设置后重试",
  });
}

/** 工具名列表：中文用顿号，其他语言用逗号。 */
export function formatAppList(
  names: readonly string[],
  language: string | undefined,
): string {
  return names.join(language?.startsWith("zh") ? "、" : ", ");
}

/** 用这把 Key 向中转站要模型列表（优先账号当前有效域，主域失败时自动沿 `.cc -> .cn -> .com` 环形回退；会话内粘性记住可用域），据此判断 Key 是否有效、能给哪些工具用。 */
export async function checkRelayKey(
  apiKey: string,
  preferredOrigin?: string | null,
): Promise<RelayKeyCheck> {
  let lastErrorMessage = "";
  const normalizedPreferred = (() => {
    const origin = originOf(preferredOrigin);
    return origin && RELAY_ORIGIN_SET.has(origin) ? origin : null;
  })();
  const firstOrigin = normalizedPreferred ?? getRawPreferredRelayOrigin();
  const origins = firstOrigin
    ? [firstOrigin, ...RELAY_ORIGINS.filter((origin) => origin !== firstOrigin)]
    : RELAY_ORIGINS;
  for (const origin of origins) {
    try {
      const models = await fetchModelsForConfig(origin, apiKey);
      setPreferredRelayOrigin(origin);
      const includeOrigin =
        origin !== EDITION.relayBaseUrl ||
        (normalizedPreferred !== null && origin !== normalizedPreferred);
      return {
        status: "ok",
        ...(includeOrigin ? { relayOrigin: origin } : {}),
        ...classifyRelayModels(models.map((model) => model.id)),
      };
    } catch (error) {
      const message = extractErrorMessage(error) || String(error);
      if (INVALID_KEY.test(message)) {
        return { status: "invalid" };
      }
      if (PAYMENT_REQUIRED_KEY.test(message)) {
        return { status: "rejected", httpStatus: 402, message };
      }
      if (FORBIDDEN_KEY.test(message)) {
        return { status: "rejected", httpStatus: 403, message };
      }
      if (RATE_LIMITED_KEY.test(message)) {
        return { status: "rejected", httpStatus: 429, message };
      }
      lastErrorMessage = message;
    }
  }
  return { status: "error", message: lastErrorMessage };
}

export interface RelayAppResult {
  appId: RelayAppId;
  ok: boolean;
  /** 目标供应商卡片 ID（用于失效 usageKeys.script 等按卡缓存） */
  providerId?: string;
  /** 配置已保存但激活切换失败 */
  savedBeforeSwitchError?: boolean;
  /** 没出错但什么都没改：已经是目标状态 */
  unchanged?: boolean;
  /** Claude Desktop 处于直连模式但卡片包含非 Claude 代理路由，需要先开启本地路由模式 */
  needsRouting?: boolean;
  error?: string;
  warnings?: string[];
  route?: RouteSwitchResult;
  codexHistorySplit?: CodexHistorySplitHint;
  providerName?: string;
}

function attachSwitchExtras(
  base: RelayAppResult,
  result: SwitchResult | undefined,
  providerName?: string,
): RelayAppResult {
  if (!result) return base;
  const next: RelayAppResult = { ...base };
  let hasMeta = false;
  if (result.warnings && result.warnings.length > 0) {
    next.warnings = result.warnings;
    hasMeta = true;
  }
  if (result.route !== undefined) {
    next.route = result.route;
    hasMeta = true;
  }
  if (result.codexHistorySplit !== undefined) {
    next.codexHistorySplit = result.codexHistorySplit;
    hasMeta = true;
  }
  if (hasMeta && providerName) {
    next.providerName = providerName;
  }
  return next;
}

export interface ApplyRelayKeyOptions {
  apiKey: string;
  apps: readonly RelayAppId[];
  /** 保存之后是否立即切到中转站 */
  activate: boolean;
  models?: RelayModelChoice;
  /** 识别出的这把 Key 能用的模型；没识别（网络不通等）时不给，已有卡片的模型就不动 */
  catalog?: RelayKeyCapabilities["catalog"];
  /** Claude Code、Gemini CLI 的请求地址（见 {@link withRelayKey}） */
  baseUrl?: string;
  /** 本次验证命中的中转站域（未验证时为 undefined，已有 `.cn` 卡保持原域） */
  relayOrigin?: string;
  /** Codex 是否允许原生生图扩展；undefined 表示保留已有设置（新建默认开启） */
  codexAllowImageGeneration?: boolean;
}

/**
 * 换 Key 时已有卡片要不要换模型：识别出了这把 Key 能用的模型、而卡片原来的模型不在里面时，
 * 换成识别出的默认模型。Claude Code 的模型由它自己挑，不管。
 */
/**
 * 一把同时支持 Claude Desktop 和 Claude Code 的 Key 在自动勾选时的默认选择：
 * 默认只勾桌面端 `claude-desktop`，避免把终端也一并覆盖；除非用户明确从 `claude`
 * （Claude Code）卡片/页面打开配置弹窗。
 */
export function defaultClaudeRelaySelection(
  apps: readonly RelayAppId[],
  preferApp?: RelayAppId,
): RelayAppId[] {
  if (apps.includes("claude-desktop") && apps.includes("claude")) {
    return preferApp === "claude"
      ? apps.filter((app) => app !== "claude-desktop")
      : apps.filter((app) => app !== "claude");
  }
  return [...apps];
}

function replacementModel(
  appId: RelayAppId,
  existing: Provider,
  models: RelayModelChoice,
  catalog: ApplyRelayKeyOptions["catalog"],
): string | undefined {
  if (appId === "claude" || appId === "claude-desktop" || !catalog) {
    return undefined;
  }
  const available = catalog[appId];
  const current = currentRelayModel(appId, existing.settingsConfig);
  if (available.length === 0 || (current && available.includes(current))) {
    return undefined;
  }
  return models[appId];
}

/** 当默认固定 ID 已被用户改作他用时，分配一个不冲突的唯一卡片 ID，避免静默覆写原配置。 */
function allocateUniqueProviderId(
  baseId: string,
  providers: Record<string, Provider>,
  now: number,
): string {
  if (!(baseId in providers)) return baseId;
  let candidate = `${baseId}-${now}`;
  let suffix = 1;
  while (candidate in providers) {
    candidate = `${baseId}-${now}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

/**
 * 给选中的工具建好（或更新）中转站卡片，需要的话切过去。
 * 一个工具失败不影响其他工具，结果逐个返回。
 */
export async function applyRelayKey({
  apiKey,
  apps,
  activate,
  models = {},
  catalog,
  baseUrl,
  relayOrigin,
  codexAllowImageGeneration,
}: ApplyRelayKeyOptions): Promise<RelayAppResult[]> {
  const key = apiKey.trim();
  const results: RelayAppResult[] = [];
  for (const appId of apps) {
    let savedTargetId: string | undefined;
    try {
      const providers = await providersApi.getAll(appId);
      const existing = findRelayProvider(appId, providers);
      const now = Date.now();
      let targetId = existing?.id ?? RELAY_PROVIDER_IDS[appId];
      let providerName = existing?.name;
      // 若本次未验证出可用域（如 /v1/models 瞬时超时），且已有卡片已在使用中转站某域（如 .cn），保留其原域
      const existingOrigin = existing
        ? originOf(providerBaseUrl(appId, existing))
        : null;
      const effectiveRelayOrigin =
        relayOrigin ??
        (existingOrigin && RELAY_ORIGIN_SET.has(existingOrigin)
          ? existingOrigin
          : undefined);
      const effectiveBaseUrl =
        baseUrl && effectiveRelayOrigin
          ? mapEditionUrlForHost(baseUrl, effectiveRelayOrigin)
          : baseUrl;
      const seededStackModels =
        appId === "claude" && catalog?.claude && catalog.claude.length > 0
          ? toClaudeStackModels(catalog.claude)
          : [];
      if (existing) {
        let nextMeta: ProviderMeta | undefined = existing.meta;
        if (
          appId === "claude-desktop" &&
          existing.meta?.claudeDesktopMode === "proxy"
        ) {
          const modeView = await proxyApi
            .getAppMode("claude-desktop")
            .catch(() => null);
          if (modeView?.mode === "direct") {
            if (areClaudeDesktopMetaDirectSafe(existing.meta)) {
              const cleanedMeta: ProviderMeta = {
                ...existing.meta,
                claudeDesktopMode: "direct",
              };
              delete cleanedMeta.claudeDesktopModelRoutes;
              nextMeta = cleanedMeta;
            } else {
              throw new RelayDesktopNeedsRoutingError();
            }
          }
        }
        if (
          appId === "claude" &&
          seededStackModels.length > 0 &&
          (!existing.meta?.stackModels ||
            existing.meta.stackModels.length === 0)
        ) {
          nextMeta = {
            ...nextMeta,
            stackModels: seededStackModels,
          };
        }
        const model = replacementModel(appId, existing, models, catalog);
        await providersApi.update(
          {
            ...existing,
            ...(nextMeta !== existing.meta ? { meta: nextMeta } : {}),
            settingsConfig: withRelayKey(appId, existing.settingsConfig, key, {
              model,
              baseUrl: effectiveBaseUrl,
              relayOrigin: effectiveRelayOrigin,
              codexAllowImageGeneration,
              allowedCodexModels:
                appId === "codex" ? catalog?.codex : undefined,
            }),
          },
          appId,
        );
      } else {
        targetId = allocateUniqueProviderId(
          RELAY_PROVIDER_IDS[appId],
          providers,
          now,
        );
        const baseCreated = buildRelayProvider(
          appId,
          key,
          models,
          now,
          effectiveBaseUrl ?? effectiveRelayOrigin,
          {
            codexAllowImageGeneration,
          },
        );
        const created: Provider = {
          ...baseCreated,
          id: targetId,
          ...(appId === "claude" && seededStackModels.length > 0
            ? {
                meta: {
                  ...baseCreated.meta,
                  stackModels: seededStackModels,
                },
              }
            : {}),
        };
        providerName = created.name;
        await providersApi.add(created, appId);
      }
      savedTargetId = targetId;
      if (appId === "claude") {
        await skipClaudeOnboarding();
      }
      let switchResult: SwitchResult | undefined;
      if (activate) {
        const current = await providersApi.getCurrent(appId);
        // 已经在用这张卡时，上面的更新已经把新 Key 写进配置文件了
        if (current !== targetId) {
          switchResult = await providersApi.switch(targetId, appId);
          if (appId === "claude") await syncClaudePlugin(false);
        }
      }
      results.push(
        attachSwitchExtras(
          { appId, ok: true, providerId: targetId },
          switchResult,
          providerName,
        ),
      );
    } catch (error) {
      const errorMessage = extractErrorMessage(error) || String(error);
      const needsRouting =
        error instanceof RelayDesktopNeedsRoutingError ||
        /switch\.desktop_needs_routing/i.test(errorMessage);
      results.push({
        appId,
        ok: false,
        ...(savedTargetId
          ? { providerId: savedTargetId, savedBeforeSwitchError: true }
          : {}),
        ...(needsRouting ? { needsRouting: true } : {}),
        error:
          error instanceof RelayDesktopNeedsRoutingError
            ? DESKTOP_NEEDS_ROUTING_ERROR
            : errorMessage,
      });
    }
  }
  return results;
}

/**
 * 只用中转站、没有 Anthropic 账号的用户，第一次打开 Claude Code 会卡在登录引导上。
 * 配置中转站时顺手跳过它（和设置里「跳过 Claude Code 初次安装确认」是同一个动作）。
 * 失败不影响配置本身：用户还可以在设置里手动打开。
 */
export async function skipClaudeOnboarding(): Promise<void> {
  try {
    const settings = await settingsApi.get();
    if (settings?.skipClaudeOnboarding) return;
    await settingsApi.applyClaudeOnboardingSkip();
    const { webdavSync: _webdavSync, ...rest } = settings;
    await settingsApi.save({ ...rest, skipClaudeOnboarding: true });
  } catch (error) {
    reportFrontendError(
      "[luchikey] Failed to skip Claude Code onboarding",
      error,
    );
  }
}

/**
 * 设置里开着「Claude 插件联动」时，切换 Claude Code 后同步 VS Code 插件的配置（和页面上切换
 * 时做的一样，见 `useProviderActions`）。失败只记日志，不影响切换。
 */
export async function syncClaudePlugin(official: boolean): Promise<void> {
  try {
    const settings = await settingsApi.get();
    if (!settings?.enableClaudePluginIntegration) return;
    await settingsApi.applyClaudePluginConfig({ official });
  } catch (error) {
    reportFrontendError("[luchikey] Failed to sync the Claude plugin", error);
  }
}

export function isCodexRelayImageEnabled(
  provider: Pick<Provider, "settingsConfig"> | undefined,
): boolean {
  const config = provider?.settingsConfig?.config;
  return typeof config === "string" && isCodexImageExtensionEnabled(config);
}

/**
 * 一键开启或关闭 Codex 中转站卡片的原生生图扩展标记；
 * 若当前正在使用该卡，后端 `providersApi.update` 会同步更新 `~/.codex/config.toml`。
 */
export async function setCodexRelayImageEnabled(
  enabled: boolean,
): Promise<RelayAppResult> {
  try {
    const providers = await providersApi.getAll("codex");
    const current = await providersApi.getCurrent("codex");
    const target =
      relayModeOf("codex", providers, current) === "relay" && current
        ? providers[current]
        : findRelayProvider("codex", providers);
    if (!target) {
      return { appId: "codex", ok: false, error: "relay_not_configured" };
    }
    const settings = target.settingsConfig ?? {};
    const currentConfig =
      typeof settings.config === "string" ? settings.config : "";
    let nextConfig: string;
    if (currentConfig.trim() === "") {
      nextConfig = buildRelayCodexConfig(
        undefined,
        codexRelayBaseUrl(getPreferredRelayOrigin()),
        { allowImageGeneration: enabled },
      );
    } else if (isRelayUrl(extractCodexBaseUrl(currentConfig))) {
      nextConfig = setCodexImageExtension(currentConfig, enabled);
    } else {
      return {
        appId: "codex",
        ok: false,
        error: "unsupported_config_format",
        providerName: target.name,
      };
    }
    if (nextConfig === currentConfig) {
      if (isCodexImageExtensionEnabled(nextConfig) === enabled) {
        return {
          appId: "codex",
          ok: true,
          unchanged: true,
          providerName: target.name,
        };
      }
      return {
        appId: "codex",
        ok: false,
        error: "unsupported_config_format",
        providerName: target.name,
      };
    }
    await providersApi.update(
      {
        ...target,
        settingsConfig: {
          ...settings,
          config: nextConfig,
        },
      },
      "codex",
    );
    return { appId: "codex", ok: true, providerName: target.name };
  } catch (error) {
    return {
      appId: "codex",
      ok: false,
      error: extractErrorMessage(error) || String(error),
    };
  }
}

/** 把一个工具切到中转站或官方账号。已经在这一边就不动；官方卡不在了就先补一张。 */
export async function switchRelayMode(
  appId: RelayAppId,
  target: "relay" | "official",
): Promise<RelayAppResult> {
  try {
    const providers = await providersApi.getAll(appId);
    const current = await providersApi.getCurrent(appId);
    // 用户正在用某一张中转站卡（或某个官方账号）时不换成另一张
    if (relayModeOf(appId, providers, current) === target) {
      return { appId, ok: true, unchanged: true };
    }
    let provider =
      target === "relay"
        ? findRelayProvider(appId, providers)
        : findOfficialProvider(appId, providers);
    if (!provider && target === "official") {
      const now = Date.now();
      const baseOfficial = buildOfficialProvider(appId, now);
      provider = {
        ...baseOfficial,
        id: allocateUniqueProviderId(baseOfficial.id, providers, now),
      };
      await providersApi.add(provider, appId);
    }
    if (!provider) {
      return { appId, ok: false, error: "relay_not_configured" };
    }
    if (provider.id === current) {
      return { appId, ok: true, unchanged: true };
    }
    const switchResult = await providersApi.switch(provider.id, appId);
    if (appId === "claude") await syncClaudePlugin(target === "official");
    return attachSwitchExtras({ appId, ok: true }, switchResult, provider.name);
  } catch (error) {
    return {
      appId,
      ok: false,
      error: extractErrorMessage(error) || String(error),
    };
  }
}

const PLATFORM_LABELS: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  gemini: "Gemini",
  antigravity: "Antigravity",
  grok: "Grok",
  deepseek: "DeepSeek",
  minimax: "MiniMax",
  kimi: "Kimi",
  qwen: "Qwen",
  zhipu: "Zhipu",
};

/** 把分组 / 配额 / 状态里返回的原始平台标识转换成统一展示名 */
export function formatPlatformName(
  platform: string | null | undefined,
  t: (key: string) => string,
): string {
  const normalized = platform?.trim().toLowerCase() ?? "";
  if (!normalized || normalized === "other") {
    return t("luchikey.tools.other");
  }
  if (Object.prototype.hasOwnProperty.call(PLATFORM_LABELS, normalized)) {
    return PLATFORM_LABELS[normalized];
  }
  return platform?.trim() || t("luchikey.tools.other");
}
