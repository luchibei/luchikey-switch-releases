/**
 * LuchiKey 版的品牌常量与默认值。
 *
 * 本应用基于开源项目 CC Switch（MIT License，Copyright (c) 2025 Jason Young）。相对上游的
 * 差异尽量集中在这里和后端的 `src-tauri/src/edition.rs`，合并上游新版本时主要核对用到
 * 这些常量的地方。界面文案里的应用名、数据目录名由 `src/i18n/brand.ts`（语言包）和
 * `luchikey/rebrand.mjs`（源码里写死的字符串）统一改写，不在这里。
 */
import type { AppId } from "@/lib/api/types";
import type { Provider, UsageScript } from "@/types";
import {
  CODEX_IMAGE_EXTENSION_HEADERS_LINE,
  buildRelayCodexCatalogUrl,
} from "@/utils/codexConfigUtils";

import { RELAY_ORIGINS } from "./relayOrigins";
export { RELAY_ORIGINS };
const [RELAY_ORIGIN] = RELAY_ORIGINS;

export const EDITION = {
  /** 应用显示名（安装包、开始菜单的名字是 tauri.conf.json 的 productName，另算） */
  appName: "LuchiKey",
  /** 上游项目名（关于页的开源致谢用） */
  upstreamName: "CC Switch",
  upstreamUrl: "https://github.com/farion1231/cc-switch",
  /** 中转站的显示名，也是预设和卡片的名字 */
  relayName: "LuchiKey",
  /** 中转站 API 地址（Claude Code、Gemini CLI 直接用；Codex 用带 /v1 的） */
  relayBaseUrl: RELAY_ORIGIN,
  relayCodexBaseUrl: `${RELAY_ORIGIN}/v1`,
  /** 控制台各页面 */
  consoleUrl: RELAY_ORIGIN,
  apiKeysUrl: `${RELAY_ORIGIN}/keys`,
  purchaseUrl: `${RELAY_ORIGIN}/purchase`,
  docsUrl: `${RELAY_ORIGIN}/api-docs`,
  tutorialUrl: `${RELAY_ORIGIN}/tutorial`,
  videoTutorialUrl: `${RELAY_ORIGIN}/assets/video-tutorial-8c8ad48c17a4.mp4`,
  /** 生图工作台与对话工作台地址（带一次性 ?handoff= 跳转） */
  imageStudioUrl: "https://image.luchi.cc/",
  chatStudioUrl: "https://chat.luchi.cc/",
  /** 邀请链接：注册页 + `?aff=邀请码`（网关只给邀请码，链接照控制台的写法拼） */
  registerUrl: `${RELAY_ORIGIN}/register`,
  /** 会员代充的商店（另一个系统；控制台里也是写死的这个地址） */
  shopUrl: "https://shop.luchi.cc/",
  /** 新版本的获取入口（客户端独立静态下载页；和后端 `DOWNLOAD_URL` 一致） */
  downloadUrl: "https://static.luchi.cc/luchikey-switch/",
  /** 应用数据目录（展示用） */
  dataDir: "~/.luchikey-switch",
  /**
   * WebDAV / S3 同步默认的远端目录（和后端 `DEFAULT_SYNC_REMOTE_ROOT` 一致）。上游用
   * `cc-switch-sync`，同一个网盘账号里两个应用会互相覆盖。
   */
  syncRemoteRoot: "luchikey-switch-sync",
  /** 深链接协议名，和后端 `DEEPLINK_SCHEME` 一致 */
  deepLinkScheme: "luchikey",
  /**
   * 应用内自动更新。已指向 LuchiKey 自建静态更新源并配置专属签名公钥，启用应用内检查与更新安装；
   * 和后端 `SELF_UPDATE_ENABLED` 一致，两边要一起改。
   */
  selfUpdateEnabled: true,
  /** 上游的「界面改版了」「更新摘要」弹窗（内容讲的是 CC Switch 各版本的变化） */
  showUpstreamNotices: false,
  /** 本版本所基于的上游版本（关于页展示；合并上游新版本时更新） */
  upstreamVersion: "4.0.59",
} as const;

export type LuchiKeyDomain = "luchi.cc" | "luchikeyai.com" | "luchikey.org" | "luchikey.cn" | "luchikey.com";

export const OFFICIAL_SITE_DOMAINS: readonly LuchiKeyDomain[] = [
  "luchi.cc",
  "luchikeyai.com",
  "luchikey.org",
  "luchikey.cn",
  "luchikey.com",
];

type LuchiKeyServiceRole = "sub2api" | "shop" | "static" | "pay" | "image" | "chat" | "apex";

function classifyLuchiKeyHostRole(host: string): LuchiKeyServiceRole | null {
  if (host === "luchikeyai.com" || host === "www.luchikeyai.com") return "sub2api";
  if (host === "app.luchikey.org") return "sub2api";
  if (host === "home.luchikey.org" || host === "shop.luchikey.org") return "shop";
  if (host === "my.luchikey.org" || host === "luchikey.org") return "apex";
  if (host === "go.luchikey.org" || host === "pay.luchikey.org") return "pay";
  const srcDomain = OFFICIAL_SITE_DOMAINS.find((d) => host === d || host.endsWith(`.${d}`));
  if (!srcDomain) return null;
  if (host === srcDomain || host === `www.${srcDomain}`) return "apex";
  const prefix = host.slice(0, -(srcDomain.length + 1));
  if (prefix === "sub2api" || prefix === "shop" || prefix === "static" || prefix === "pay" || prefix === "image" || prefix === "chat") {
    return prefix;
  }
  return null;
}

function hostForRole(role: LuchiKeyServiceRole, targetDomain: LuchiKeyDomain, pathname = ""): string {
  if (targetDomain === "luchikeyai.com") {
    switch (role) {
      case "sub2api": return "luchikeyai.com";
      case "shop": return "home.luchikey.org";
      case "static": return "luchikeyai.com";
      case "pay": return "go.luchikey.org";
      case "image": return "image.luchikey.cn";
      case "chat": return "chat.luchikey.cn";
      case "apex": return "my.luchikey.org";
    }
  }
  if (targetDomain === "luchikey.org") {
    switch (role) {
      case "sub2api": return "app.luchikey.org";
      case "shop": return "home.luchikey.org";
      case "static": return "app.luchikey.org";
      case "pay": return "go.luchikey.org";
      case "image": return "image.luchikey.cn";
      case "chat": return "chat.luchikey.cn";
      case "apex": return "my.luchikey.org";
    }
  }
  if (role === "static" && pathname.startsWith("/luchikey-switch")) {
    return `static.${targetDomain}`;
  }
  if (role === "apex") return targetDomain;
  return `${role}.${targetDomain}`;
}

/** 根据当前网关 host/URL 判定所属主域；支持 `luchi.cc` / `luchikey.org` / `luchikey.cn` / `luchikey.com`，其余默认 `luchi.cc`。 */
export function resolveLuchiKeyDomain(
  relayHostOrUrl?: string | null,
): LuchiKeyDomain {
  const raw = relayHostOrUrl?.trim();
  if (!raw) return "luchi.cc";
  let host = raw.toLowerCase();
  if (host.includes("://")) {
    try {
      host = new URL(host).hostname.toLowerCase();
    } catch {
      return "luchi.cc";
    }
  } else {
    host = host.replace(/\/.*$/, "").replace(/:\d+$/, "");
  }
  host = host.replace(/\.+$/, "");
  if (host === "luchikeyai.com" || host.endsWith(".luchikeyai.com")) {
    return "luchikeyai.com";
  }
  if (host === "luchikey.org" || host.endsWith(".luchikey.org")) {
    return "luchikey.org";
  }
  if (host === "luchikey.cn" || host.endsWith(".luchikey.cn")) {
    return "luchikey.cn";
  }
  if (host === "luchikey.com" || host.endsWith(".luchikey.com")) {
    return "luchikey.com";
  }
  return "luchi.cc";
}

/** 将站点 URL 按当前网关域名映射到同家族主域（`luchi.cc` / `luchikey.org` / `luchikey.cn` / `luchikey.com`）；`pay.*` 强制升级为 `https:`。 */
export function mapEditionUrlForHost(
  url: string,
  relayHostOrUrl?: string | null,
): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    const isPayMirror =
      host === "pay.luchi.cc" ||
      host === "pay.luchikey.com" ||
      host === "pay.luchikey.cn" ||
      host === "pay.luchikey.org" ||
      host === "go.luchikey.org";
    if (isPayMirror && parsed.protocol === "http:") {
      parsed.protocol = "https:";
    }
    const hasRelayHost = Boolean(relayHostOrUrl?.trim());
    if (hasRelayHost) {
      const targetDomain = resolveLuchiKeyDomain(relayHostOrUrl);
      const role = classifyLuchiKeyHostRole(host);
      if (role) {
        const nextHost = hostForRole(role, targetDomain, parsed.pathname);
        if (nextHost && nextHost !== host) {
          parsed.hostname = nextHost;
        } else if (isPayMirror) {
          parsed.hostname = host;
        }
      } else if (isPayMirror) {
        parsed.hostname = host;
      }
    } else if (!isPayMirror || parsed.protocol !== "https:") {
      return url;
    } else {
      parsed.hostname = host;
    }
    const mapped = parsed.toString();
    if (!url.endsWith("/") && mapped.endsWith("/")) {
      return mapped.slice(0, -1);
    }
    return mapped;
  } catch {
    return url;
  }
}

/**
 * 中转站控制台里的页面（站内路径），给账号页的快捷入口和各处「去控制台」用。控制台在应用
 * 自己的窗口里打开（见 `src/lib/luchikey/console.ts`），没登录时控制台先显示登录页，登录后
 * 回到这一页。路径以网关前端的路由为准（`frontend/src/router/index.ts`）。
 */
export const RELAY_CONSOLE_PAGES = {
  dashboard: "/dashboard",
  keys: "/keys",
  purchase: "/purchase",
  orders: "/orders",
  invoices: "/invoices",
  redeem: "/redeem",
  usage: "/usage",
  checkin: "/checkin",
  membershipRecharge: "/membership-recharge",
  subscriptions: "/subscriptions",
  channelStatus: "/monitor",
  pelicanShowcase: "/pelican-showcase",
  mcpSettings: "/settings/mcp",
  affiliate: "/affiliate",
  supportTickets: "/support-tickets",
  price: "/price",
  profile: "/profile",
  tutorial: "/tutorial",
  // 全部功能 / 快捷搜索：应用里还没有原生页面的控制台页
  keyUsage: "/key-usage",
  batchImage: "/batch-image",
  tutorialClaudeCode: "/tutorial/claude-code",
  tutorialCodex: "/tutorial/codex",
  tutorialCodexImage: "/tutorial/codex-image",
  apiDocs: "/api-docs",
  // 登录页上的「注册」「忘记密码」
  register: "/register",
  forgotPassword: "/forgot-password",
} as const;
export type RelayConsolePage = keyof typeof RELAY_CONSOLE_PAGES;

/** 中转站支持、能一键配置的三个命令行工具。 */
export const RELAY_APPS = ["claude", "codex", "gemini"] as const;
export type RelayAppId = (typeof RELAY_APPS)[number];

export function isRelayApp(appId: AppId | string): appId is RelayAppId {
  return (RELAY_APPS as readonly string[]).includes(appId);
}

/** 一键配置建的中转站卡片用固定 id：再配置一次是更新这张卡，不会越配越多。 */
export const RELAY_PROVIDER_IDS: Record<RelayAppId, string> = {
  claude: "luchikey-claude",
  codex: "luchikey-codex",
  gemini: "luchikey-gemini",
};

/** 后端启动时建好的官方卡（`providers_seed.rs`）。 */
export const OFFICIAL_PROVIDER_IDS: Record<RelayAppId, string> = {
  claude: "claude-official",
  codex: "codex-official",
  gemini: "gemini-official",
};

/** 各工具的默认模型；一键配置时会按 Key 实际能用的模型调整（见 `pickRelayModel`）。 */
export const RELAY_DEFAULT_MODELS = {
  codex: "gpt-6.2-sol",
  gemini: "gemini-3.8-flash",
} as const;

/** 控制台给 gpt-6.2-sol 配的上下文窗口，其他模型不写这一项。 */
const CODEX_CONTEXT_WINDOWS: Record<string, number> = {
  "gpt-6.2-sol": 272000,
};

/** 控制台给这个模型配的上下文窗口；没配的模型返回 undefined（用 Codex 自己的默认值）。 */
export function codexContextWindow(model: string): number | undefined {
  return CODEX_CONTEXT_WINDOWS[model];
}

/**
 * 卡片上显示余额用的查询脚本，和控制台「导入到 CC Switch」带的是同一份：
 * 用这把 Key 查 `/v1/usage`。`{{baseUrl}}` 由后端换成卡片的地址（Codex 的带 /v1，
 * 所以先去掉再拼）。脚本在受限的沙箱里跑，只能向卡片地址的同源 HTTPS 发一个请求。
 */
export const RELAY_USAGE_SCRIPT = `({
    request: {
      url: "{{baseUrl}}".replace(/\\/+$/, "").replace(/\\/v1$/, "") + "/v1/usage?balance_only=1",
      method: "GET",
      headers: { "Authorization": "Bearer {{apiKey}}" }
    },
    extractor: function(response) {
      const remaining = response?.remaining ?? response?.quota?.remaining ?? response?.balance;
      const unit = response?.unit ?? response?.quota?.unit ?? "USD";
      return {
        isValid: response?.is_active ?? response?.isValid ?? true,
        remaining,
        unit
      };
    }
  })`;

function relayUsageScript(): UsageScript {
  return {
    enabled: true,
    language: "javascript",
    code: RELAY_USAGE_SCRIPT,
    timeout: 15,
    autoQueryInterval: 30,
  };
}

const tomlString = (value: string) => JSON.stringify(value);

/**
 * Codex 卡片的 config.toml。形状和上游第三方预设（`generateThirdPartyConfig`）一致，
 * 多出来的两行是控制台现在给用户的配置里有的：
 * - `model_context_window`：只对 gpt-6.2-sol 写；
 * - `http_headers` 里的标记：Codex 0.164 起靠它给自定义 Key 的供应商启用自带的图片工具，
 *   它不是凭据。
 * Key 不写在这里：存在卡片的 `auth.OPENAI_API_KEY` 里，切换时由后端写进这张表的
 * `experimental_bearer_token`，不进 `auth.json`。
 */
export function codexRelayBaseUrl(baseUrl?: string): string {
  const raw = baseUrl?.trim();
  if (raw) {
    try {
      return `${new URL(raw).origin}/v1`;
    } catch {
      // fall back to default below
    }
  }
  return EDITION.relayCodexBaseUrl;
}

export function buildRelayCodexConfig(
  model: string = RELAY_DEFAULT_MODELS.codex,
  baseUrl?: string,
  options: { allowImageGeneration?: boolean } = {},
): string {
  const contextWindow = CODEX_CONTEXT_WINDOWS[model];
  const endpoint = codexRelayBaseUrl(baseUrl);
  const catalog = buildRelayCodexCatalogUrl(endpoint, model);
  const lines = [
    `model_provider = "custom"`,
    `model = ${tomlString(model)}`,
    `model_reasoning_effort = "high"`,
    ...(contextWindow ? [`model_context_window = ${contextWindow}`] : []),
    ``,
    `[model_providers.custom]`,
    `name = ${tomlString(EDITION.relayName)}`,
    `base_url = ${tomlString(endpoint)}`,
    // Let Codex discover model-specific modes such as Astra's persistent mode.
    ...(catalog ? [`model_catalog_url = ${tomlString(catalog)}`] : []),
    `wire_api = "responses"`,
    `supports_websockets = true`,
    `requires_openai_auth = true`,
    ...(options.allowImageGeneration !== false
      ? [CODEX_IMAGE_EXTENSION_HEADERS_LINE]
      : []),
  ];
  return lines.join("\n");
}

export interface RelayModelChoice {
  codex?: string;
  gemini?: string;
}

/**
 * 新建中转站卡片时的 settingsConfig（三个工具各自的形状，和上游深链接导入建的行一致）。
 * `baseUrl`：Claude Code、Gemini CLI 的请求地址（Antigravity 分组的 Key 要走 `/antigravity`）。
 */
export function buildRelaySettingsConfig(
  appId: RelayAppId,
  apiKey: string,
  models: RelayModelChoice = {},
  baseUrl: string = EDITION.relayBaseUrl,
  options: { codexAllowImageGeneration?: boolean } = {},
): Record<string, unknown> {
  switch (appId) {
    case "claude":
      return {
        env: {
          ANTHROPIC_BASE_URL: baseUrl,
          ANTHROPIC_AUTH_TOKEN: apiKey,
        },
      };
    case "codex":
      return {
        auth: { OPENAI_API_KEY: apiKey },
        config: buildRelayCodexConfig(models.codex, baseUrl, {
          allowImageGeneration: options.codexAllowImageGeneration,
        }),
      };
    case "gemini":
      return {
        env: {
          GOOGLE_GEMINI_BASE_URL: baseUrl,
          GEMINI_API_KEY: apiKey,
          GEMINI_MODEL: models.gemini ?? RELAY_DEFAULT_MODELS.gemini,
        },
      };
  }
}

/** 新建的中转站卡片（固定 id）。 */
export function buildRelayProvider(
  appId: RelayAppId,
  apiKey: string,
  models: RelayModelChoice = {},
  now: number = Date.now(),
  baseUrl?: string,
  options?: { codexAllowImageGeneration?: boolean },
): Provider {
  return {
    id: RELAY_PROVIDER_IDS[appId],
    name: EDITION.relayName,
    settingsConfig: buildRelaySettingsConfig(
      appId,
      apiKey,
      models,
      baseUrl,
      options,
    ),
    websiteUrl: baseUrl
      ? mapEditionUrlForHost(EDITION.consoleUrl, baseUrl)
      : EDITION.consoleUrl,
    category: "third_party",
    createdAt: now,
    // 排在最前面：这个应用的主角
    sortIndex: 0,
    icon: "luchikey",
    meta: { usage_script: relayUsageScript() },
  };
}

type PresetLike = {
  name?: string;
  websiteUrl?: string;
  category?: string;
  isOfficial?: boolean;
  isCustomTemplate?: boolean;
  requiresOAuth?: boolean;
  providerType?: string;
};

function sameOrigin(url: string | undefined, origin: string): boolean {
  if (!url) return false;
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/** 这条预设是不是中转站自己的。 */
export function isRelayPreset(preset: PresetLike): boolean {
  return RELAY_ORIGINS.some((origin) =>
    sameOrigin(preset.websiteUrl, new URL(origin).origin),
  );
}

/**
 * 「添加供应商」里列哪些预设：只留官方登录和中转站自己的，上游带的其他第三方预设不列
 * （别家的服务仍然可以用「自定义配置」手动添加）。托管账号类的预设（用 ChatGPT / Copilot
 * 登录驱动别的工具）依赖本地路由，也不列。
 */
export function isPresetVisibleInEdition(preset: PresetLike): boolean {
  if (isRelayPreset(preset)) return true;
  if (preset.isCustomTemplate) return true;
  // 只看分类：Codex 的「OpenAI Official」带着托管登录的标记，但它就是 Codex 自己的官方登录，
  // 要列；「Azure OpenAI」之类带 isOfficial 却归在第三方的、各工具借别家账号登录的（归在
  // 第三方，要本地路由）都不列。
  return preset.category === "official";
}

/**
 * 测试环境不过滤：上游的表单测试是按上游的全部预设写的，继续跑它们才能看住继承来的表单
 * 逻辑。过滤规则本身由 `tests/config/edition.test.ts` 覆盖。
 */
const FILTER_PRESETS_BY_DEFAULT = import.meta.env?.MODE !== "test";

/**
 * LuchiKey 客户端的外壳（侧栏目录、登录页、默认进首页）。和上面同理，测试环境关掉：
 * 上游的整机集成测试（`tests/integration/App.test.tsx`）按上游的侧栏和默认页写的，继续
 * 跑它们才能看住继承来的界面逻辑；外壳本身由 `tests/components/luchikey/` 覆盖。
 */
export const LUCHIKEY_SHELL_ENABLED = import.meta.env?.MODE !== "test";

/** 按 [`isPresetVisibleInEdition`] 过滤预设列表（保持原有顺序和各项的 id）。 */
export function filterEditionPresetEntries<T extends { preset: unknown }>(
  entries: T[],
  enabled: boolean = FILTER_PRESETS_BY_DEFAULT,
): T[] {
  if (!enabled) return entries;
  return entries.filter((entry) =>
    isPresetVisibleInEdition(entry.preset as PresetLike),
  );
}

/** 过滤跨应用统一供应商预设（在 LuchiKey 版本中隐藏第三方中转如 NewAPI）。 */
export function filterEditionUniversalPresets<T extends { websiteUrl?: string }>(
  presets: readonly T[],
  enabled: boolean = FILTER_PRESETS_BY_DEFAULT,
): T[] {
  if (!enabled) return [...presets];
  return presets.filter((preset) =>
    isRelayPreset({ websiteUrl: preset.websiteUrl }),
  );
}

/**
 * LuchiKey 版本图标选择器允许展示的图标白名单（仅保留 LuchiKey、官方模型/厂商、主流云服务与本机 CLI/工具图标）。
 * 使用白名单替代黑名单，避免键名失配或上游新增第三方中转站/竞品图标时漏网。
 */
const ALLOWED_EDITION_ICONS = new Set<string>([
  "luchikey",
  // 官方模型与厂商
  "openai",
  "anthropic",
  "claude",
  "gemini",
  "google",
  "gemma",
  "palm",
  "grok",
  "xai",
  "deepseek",
  "kimi",
  "minimax",
  "zhipu",
  "chatglm",
  "mistral",
  "meta",
  "cohere",
  "perplexity",
  "stability",
  "midjourney",
  "huggingface",
  "qwen",
  "qianwenai",
  "qwencloud",
  "baidu",
  "wenxin",
  "alibaba",
  "bailian",
  "tencent",
  "hunyuan",
  "bytedance",
  "doubao",
  "huoshan",
  "byteplus",
  "stepfun",
  "yi",
  "zeroone",
  "nvidia",
  // 主流云服务
  "aws",
  "azure",
  "googlecloud",
  "cloudflare",
  "huawei",
  "digitalocean",
  "vercel",
  // 官方 CLI、编辑器与本机运行工具
  "github",
  "githubcopilot",
  "copilot",
  "ollama",
  "lmstudio",
  "llamacpp",
  "vllm",
  "cline",
  "notion",
  "antigravity",
  "openclaw",
  "hermes",
  "omp",
  "qoder",
  "zcode",
  "codebuddy",
  "workbuddy",
  "commandcode",
]);

export function isIconVisibleInEdition(
  iconName: string,
  enabled: boolean = LUCHIKEY_SHELL_ENABLED,
): boolean {
  if (!enabled) return true;
  const normalized = iconName.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  return ALLOWED_EDITION_ICONS.has(normalized);
}
