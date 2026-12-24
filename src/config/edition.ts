/**
 * LuchiKey 版的品牌常量与供应商配置默认值。
 *
 * 纯常量、域名映射与特性开关已拆至 `src/config/editionCore.ts`（供托盘面板与启动入口零依赖复用），
 * 本文件完整重导出并保留供应商配置构造函数，保持全部现有调用方与单测兼容。
 */
import type { Provider, UsageScript } from "@/types";
import {
  CODEX_IMAGE_EXTENSION_HEADERS_LINE,
  buildRelayCodexCatalogUrl,
} from "@/utils/codexRelayCatalog";
import {
  CODEX_CONTEXT_WINDOWS,
  EDITION,
  RELAY_DEFAULT_MODELS,
  RELAY_PROVIDER_IDS,
  codexRelayBaseUrl,
  mapEditionUrlForHost,
  type RelayAppId,
} from "./editionCore";

export {
  EDITION,
  LUCHIKEY_SHELL_ENABLED,
  OFFICIAL_PROVIDER_IDS,
  OFFICIAL_SITE_DOMAINS,
  RELAY_APPS,
  RELAY_CONSOLE_PAGES,
  RELAY_DEFAULT_MODELS,
  RELAY_ORIGINS,
  RELAY_PROVIDER_IDS,
  codexContextWindow,
  codexRelayBaseUrl,
  filterEditionPresetEntries,
  filterEditionUniversalPresets,
  isIconVisibleInEdition,
  isPresetVisibleInEdition,
  isRelayApp,
  isRelayPreset,
  mapEditionUrlForHost,
  type RelayAppId,
  type RelayConsolePage,
} from "./editionCore";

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
export function buildRelayCodexConfig(
  model: string = RELAY_DEFAULT_MODELS.codex,
  baseUrl?: string,
  options: { allowImageGeneration?: boolean; pinCatalogModel?: boolean } = {},
): string {
  const contextWindow = CODEX_CONTEXT_WINDOWS[model];
  const endpoint = codexRelayBaseUrl(baseUrl);
  const catalog = buildRelayCodexCatalogUrl(endpoint, model, {
    pinModel: options.pinCatalogModel,
  });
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
    case "claude-desktop":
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
    meta:
      appId === "claude-desktop"
        ? {
            usage_script: relayUsageScript(),
            claudeDesktopMode: "direct",
            apiFormat: "anthropic",
          }
        : { usage_script: relayUsageScript() },
  };
}
