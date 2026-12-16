import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";

/**
 * 「Cherry Studio 一键导入」：和网页控制台一样（网关 `UseKeyModal.vue` 的
 * `cherryStudioDeeplink`）把服务商信息交给 Cherry Studio。链接
 * `cherrystudio://providers/api-keys?v=1&data=…` 由后端命令 `open_cherry_studio_import`
 * 校验、拼好再交给系统打开：这里只算字段，拿不到也拼不了链接。
 */

/** Cherry Studio 的服务商类型：gemini、anthropic 照填，其他平台都按 OpenAI 兼容 */
export type CherryProviderType = "openai" | "anthropic" | "gemini";

/** 交给 `open_cherry_studio_import` 的字段（后端校验：baseUrl 要是 https，Key 不能有空白） */
export interface CherryImportInput {
  /** Cherry Studio 里服务商的 ID：`luchikey-{平台}` */
  id: string;
  /** 显示名：站点名；Key 跨多个平台时是「站点名 (平台)」 */
  name: string;
  type: CherryProviderType;
  /** gemini、anthropic 是根地址；antigravity 是 `{根}/antigravity/v1`；其他是 `{根}/v1` */
  baseUrl: string;
  apiKey: string;
}

export interface CherryImportOptions {
  /** 分组的平台：openai、anthropic、gemini、antigravity、grok…… */
  platform: string | null | undefined;
  /** 中转站的根地址（https）：用 `relayApiBase(设置里的 apiBaseUrl)`；末尾的 `/v1`、`/` 会去掉 */
  baseRoot: string;
  /** 完整的 Key */
  apiKey: string;
  /** 站点名；空的时候用 LuchiKey */
  siteName?: string | null;
  /** 这把 Key 的分组跨了不止一个平台：名字带上平台，免得在 Cherry Studio 里重名 */
  multiPlatform?: boolean;
}

const DEFAULT_SITE_NAME = "LuchiKey";

export function cherryProviderType(platform: string): CherryProviderType {
  const normalized = platform.trim().toLowerCase();
  if (normalized === "gemini" || normalized === "anthropic") return normalized;
  return "openai";
}

/**
 * 按平台算导入的字段（规则同网页）。没有平台或没有 Key 时给 null：这时不显示一键导入按钮。
 */
export function cherryImportInput(
  options: CherryImportOptions,
): CherryImportInput | null {
  const platform = options.platform?.trim().toLowerCase() ?? "";
  const apiKey = options.apiKey.trim();
  if (!platform || !apiKey) return null;
  const type = cherryProviderType(platform);
  const root = options.baseRoot
    .trim()
    .replace(/\/v1\/?$/, "")
    .replace(/\/+$/, "");
  const baseUrl =
    type !== "openai"
      ? root
      : platform === "antigravity"
        ? `${root}/antigravity/v1`
        : `${root}/v1`;
  const site = options.siteName?.trim() || DEFAULT_SITE_NAME;
  return {
    id: `luchikey-${platform}`,
    name: options.multiPlatform ? `${site} (${platform})` : site,
    type,
    baseUrl,
    apiKey,
  };
}

const OpenedSchema = z.boolean();

/**
 * 让系统打开 Cherry Studio 的导入链接。成功只表示已经交给系统（没装 Cherry Studio 时 Windows
 * 会弹出选择应用的对话框，这也算成功）。失败时以带原因码的 `RelayError` 拒绝（不含 Key）：
 * 内容不合规（多半是 API 地址不是 https）是 `CHERRY_IMPORT_INVALID`，系统没打开是
 * `CHERRY_IMPORT_OPEN_FAILED`。界面用 `relayErrorMessage(t, error)` 按界面语言显示。
 */
export async function openCherryStudioImport(
  input: CherryImportInput,
): Promise<boolean> {
  return OpenedSchema.parse(
    await invoke<unknown>("open_cherry_studio_import", { input }),
  );
}
