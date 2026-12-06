import { EDITION } from "@/config/edition";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { keyGroups } from "@/lib/luchikey/keyTools";

/** 「在其他软件中使用」里给的几种旧写法 ID（兼容保留） */
export const SNIPPET_IDS = ["claudeCode", "codex", "curl", "python"] as const;
export type SnippetId = (typeof SNIPPET_IDS)[number];

/** 环境变量的写法：PowerShell、Windows CMD 或 macOS / Linux shell */
export type SnippetShell = "powershell" | "cmd" | "bash";

export interface KeyEndpoints {
  /** Anthropic 工具（Claude Code 等）用的地址，不带 /v1 */
  anthropic: string;
  /** OpenAI 兼容工具用的地址（带 /v1） */
  openai: string;
  /** Gemini 原生接口地址（带 /v1beta） */
  gemini: string;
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

export function keyEndpointsForPlatform(
  base: string,
  platform: string,
): KeyEndpoints {
  const antigravity = platform.trim().toLowerCase() === "antigravity";
  const anthropic = antigravity ? `${base}/antigravity` : base;
  return {
    anthropic,
    openai: `${anthropic}/v1`,
    gemini: `${anthropic}/v1beta`,
  };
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
    resolved.every(
      (group) => group.platform.trim().toLowerCase() === "antigravity",
    );
  const anthropic = antigravity ? `${base}/antigravity` : base;
  return {
    anthropic,
    openai: `${anthropic}/v1`,
    gemini: `${anthropic}/v1beta`,
  };
}

/** 按主分组的平台先打开哪一种写法 */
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

/** 放进双引号里的值：去掉引号、反引号、$ 和反斜杠 */
export const cleanEnvValue = (value: string) => value.replace(/["`$\\]/g, "");

/** CMD 值再去掉 & | < > ^ % 和换行 */
export const cleanCmdValue = (value: string) =>
  cleanEnvValue(value).replace(/[&|<>^%\r\n]/g, "");

const quoted = (value: string) => `"${cleanEnvValue(value)}"`;

export function envLines(
  shell: SnippetShell,
  vars: readonly (readonly [string, string])[],
  comments: Readonly<Record<string, string>> = {},
): string {
  return vars
    .map(([name, value]) => {
      const comment = comments[name];
      if (shell === "powershell") {
        const line = `$env:${name} = ${quoted(value)}`;
        return comment ? `${line} # ${comment}` : line;
      }
      if (shell === "cmd") {
        return `set ${name}=${cleanCmdValue(value)}`;
      }
      const line = `export ${name}=${quoted(value)}`;
      return comment ? `${line} # ${comment}` : line;
    })
    .join("\n");
}

/** 一种写法的代码（兼容保留） */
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
