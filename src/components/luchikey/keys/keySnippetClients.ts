import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { keyGroups } from "@/lib/luchikey/keyTools";

export const ELSEWHERE_CLIENT_IDS = [
  "claudeCode",
  "codex",
  "geminiCli",
  "grokCli",
  "cursor",
  "windsurf",
  "cline",
  "cherryStudio",
  "openCode",
  "code",
] as const;

export type ElsewhereClientId = (typeof ELSEWHERE_CLIENT_IDS)[number];

export interface PlatformEntry {
  platform: string;
  group: RelayGroup;
}

/** 提取 Key 涉及的所有平台（最多 4 个，主分组平台排第一） */
export function keyPlatformEntries(
  apiKey: Pick<RelayApiKey, "groupId" | "groupIds" | "group">,
  groups: readonly RelayGroup[],
): PlatformEntry[] {
  const resolved = keyGroups(apiKey, groups);
  const seen = new Set<string>();
  const entries: PlatformEntry[] = [];
  for (const group of resolved) {
    const platform = group.platform.trim().toLowerCase();
    if (!platform || seen.has(platform)) continue;
    seen.add(platform);
    entries.push({ platform, group });
    if (entries.length >= 4) break;
  }
  return entries;
}

export function clientTabsForGroup(
  group: RelayGroup | null | undefined,
): ElsewhereClientId[] {
  if (!group) return [];
  const platform = group.platform.trim().toLowerCase();
  if (platform === "typesafe") return [];
  if (group.claudeCodeOnly) return ["claudeCode"];

  switch (platform) {
    case "openai":
      return [
        ...(group.allowMessagesDispatch ? (["claudeCode"] as const) : []),
        "codex",
        "openCode",
        "cursor",
        "windsurf",
        "cline",
        "cherryStudio",
        "code",
      ];
    case "gemini":
      return [
        "geminiCli",
        "openCode",
        "cursor",
        "windsurf",
        "cline",
        "cherryStudio",
        "code",
      ];
    case "antigravity":
      return [
        "claudeCode",
        "geminiCli",
        "openCode",
        "cursor",
        "windsurf",
        "cline",
        "cherryStudio",
        "code",
      ];
    case "grok":
      return ["grokCli", "openCode", "cursor", "cline", "cherryStudio", "code"];
    default:
      return [
        "claudeCode",
        "openCode",
        "cursor",
        "windsurf",
        "cline",
        "cherryStudio",
        "code",
      ];
  }
}

export function defaultClientForPlatform(
  platform: string,
  tabs: readonly ElsewhereClientId[],
): ElsewhereClientId {
  if (tabs.length === 0) return "code";
  const normalized = platform.trim().toLowerCase();
  const preferred: Record<string, ElsewhereClientId> = {
    anthropic: "claudeCode",
    antigravity: "claudeCode",
    openai: "codex",
    gemini: "geminiCli",
    grok: "grokCli",
  };
  const candidate = preferred[normalized] ?? "code";
  return tabs.includes(candidate) ? candidate : tabs[0];
}
