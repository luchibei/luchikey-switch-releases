import { relayCatalogUrl } from "@/config/relayOrigins";

/**
 * Codex 原生生图扩展请求头配置行（纯常量，不依赖 TOML 解析器）。
 */
export const CODEX_IMAGE_EXTENSION_HEADER = "x-openai-actor-authorization";
export const CODEX_IMAGE_EXTENSION_VALUE = "local-image-extension";
export const CODEX_IMAGE_EXTENSION_HEADERS_LINE =
  'http_headers = { "x-openai-actor-authorization" = "local-image-extension" }';

/**
 * 为 LuchiKey 中转站 Codex 端点构造 `model_catalog_url`；
 * 有选定模型时附加 `?format=codex&model=<encoded>`，让多分组 + 限模型 Key 的目录刷新准确路由到目标分组。
 */
export const buildRelayCodexCatalogUrl = (
  endpoint: string,
  model?: string | null,
): string | undefined => {
  const baseCatalog = relayCatalogUrl(endpoint);
  if (!baseCatalog) return undefined;
  const trimmedModel = model?.trim();
  if (!trimmedModel) return baseCatalog;
  return `${baseCatalog}?format=codex&model=${encodeURIComponent(trimmedModel)}`;
};
