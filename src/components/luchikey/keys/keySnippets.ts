import { EDITION } from "@/config/edition";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { keyGroups } from "@/lib/luchikey/keyTools";

/** 「在其他软件中使用」里给的几种写法 */
export const SNIPPET_IDS = ["claudeCode", "codex", "curl", "python"] as const;
export type SnippetId = (typeof SNIPPET_IDS)[number];

/** 环境变量的写法：Windows 的 PowerShell，或 macOS / Linux 的 shell */
export type SnippetShell = "powershell" | "bash";

export interface KeyEndpoints {
  /** Anthropic 工具（Claude Code 等）用的地址，不带 /v1 */
  anthropic: string;
  /** OpenAI 兼容工具用的地址（带 /v1） */
  openai: string;
}

/**
 * 网关自己报的 API 地址：是 https 的完整地址才用（去掉末尾的 /、查询和锚点），
 * 否则（没配、http、乱写）用内置的中转站地址。
 */
export function relayApiBase(apiBaseUrl: string | null | undefined): string {
  const raw = apiBaseUrl?.trim();
  if (!raw) return EDITION.relayBaseUrl;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) {
      return EDITION.relayBaseUrl;
    }
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  } catch {
    return EDITION.relayBaseUrl;
  }
}

/** 这把 Key 的分组都是 Antigravity 时走 /antigravity 下面（和一键配置一致） */
export function keyEndpoints(
  base: string,
  key: Pick<RelayApiKey, "groupId" | "groupIds" | "group">,
  groups: readonly RelayGroup[],
): KeyEndpoints {
  const resolved = keyGroups(key, groups);
  const antigravity =
    resolved.length > 0 &&
    resolved.every((group) => group.platform === "antigravity");
  const anthropic = antigravity ? `${base}/antigravity` : base;
  return { anthropic, openai: `${anthropic}/v1` };
}

/** 按主分组的平台先打开哪一种写法：Claude 系的给 Claude Code，OpenAI 的给 Codex，其余给 curl */
export function defaultSnippet(
  key: Pick<RelayApiKey, "groupId" | "groupIds" | "group">,
  groups: readonly RelayGroup[],
): SnippetId {
  const platform = (keyGroups(key, groups)[0] ?? key.group)?.platform
    ?.trim()
    .toLowerCase();
  if (platform === "anthropic" || platform === "antigravity") {
    return "claudeCode";
  }
  if (platform === "openai") return "codex";
  return "curl";
}

/** 系统是不是 Windows（决定环境变量先给哪种写法） */
export function defaultShell(userAgent: string): SnippetShell {
  return /windows/i.test(userAgent) ? "powershell" : "bash";
}

/** 放进双引号里的值：Key 和地址只会有字母、数字和 URL 字符，这里再挡一下引号和 $ */
const quoted = (value: string) => `"${value.replace(/["`$\\]/g, "")}"`;

function envLines(
  shell: SnippetShell,
  vars: readonly (readonly [string, string])[],
): string {
  return vars
    .map(([name, value]) =>
      shell === "powershell"
        ? `$env:${name} = ${quoted(value)}`
        : `export ${name}=${quoted(value)}`,
    )
    .join("\n");
}

/** 一种写法的代码；`key` 是要显示的样子（打码的或完整的），复制时传完整的 */
export function buildSnippet(
  id: SnippetId,
  endpoints: KeyEndpoints,
  key: string,
  shell: SnippetShell,
): string {
  switch (id) {
    case "claudeCode":
      return envLines(shell, [
        ["ANTHROPIC_BASE_URL", endpoints.anthropic],
        ["ANTHROPIC_AUTH_TOKEN", key],
      ]);
    case "codex":
      return envLines(shell, [
        ["OPENAI_BASE_URL", endpoints.openai],
        ["OPENAI_API_KEY", key],
      ]);
    case "curl": {
      // Windows PowerShell 里 curl 是 Invoke-WebRequest 的别名，要写 curl.exe
      const bin = shell === "powershell" ? "curl.exe" : "curl";
      return `${bin} ${quoted(`${endpoints.openai}/models`)} -H ${quoted(`Authorization: Bearer ${key}`)}`;
    }
    case "python":
      return [
        "from openai import OpenAI",
        "",
        "client = OpenAI(",
        `    base_url=${quoted(endpoints.openai)},`,
        `    api_key=${quoted(key)},`,
        ")",
        "for model in client.models.list():",
        "    print(model.id)",
      ].join("\n");
  }
}
