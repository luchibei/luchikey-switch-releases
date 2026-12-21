import { relayCatalogUrl } from "@/config/relayOrigins";

/**
 * Codex 原生生图扩展请求头配置行（纯常量，不依赖 TOML 解析器）。
 */
export const CODEX_IMAGE_EXTENSION_HEADER = "x-openai-actor-authorization";
export const CODEX_IMAGE_EXTENSION_VALUE = "local-image-extension";
export const CODEX_IMAGE_EXTENSION_HEADERS_LINE =
  'http_headers = { "x-openai-actor-authorization" = "local-image-extension" }';

export const CODEX_ASTRA_MODEL = "gpt-6.3-astra";

/**
 * 为 LuchiKey 中转站 Codex 端点构造 `model_catalog_url`：
 * 默认生成 `.../v1/models?format=codex`（不无条件追加 `&model=`，保留多分组模型聚合）；
 * 仅在 Astra 专用模型或调用方明确声明 `pinModel: true`（受限模型白名单）时追加 `&model=<encoded>`。
 */
export const buildRelayCodexCatalogUrl = (
  endpoint: string,
  model?: string | null,
  options?: { pinModel?: boolean },
): string | undefined => {
  const baseCatalog = relayCatalogUrl(endpoint);
  if (!baseCatalog) return undefined;
  const trimmedModel = model?.trim();
  const shouldPinModel =
    Boolean(trimmedModel) &&
    (options?.pinModel === true ||
      trimmedModel!.toLowerCase() === CODEX_ASTRA_MODEL);
  if (shouldPinModel && trimmedModel) {
    return `${baseCatalog}?format=codex&model=${encodeURIComponent(trimmedModel)}`;
  }
  return `${baseCatalog}?format=codex`;
};
