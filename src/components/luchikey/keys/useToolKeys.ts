import { useMemo } from "react";
import { useProvidersQuery } from "@/lib/query";
import { RELAY_APPS, type RelayAppId } from "@/config/edition";
import { findRelayProvider, relayModeOf } from "@/lib/luchikey/relay";
import { relayProviderKey } from "@/lib/luchikey/keyTools";

export type ToolKeyStatus = "ready" | "loading" | "error" | "unknown";

export interface ToolKeyState {
  /** 工具配置的读取状态：未就绪时不能把「未知」当作未使用 */
  status: ToolKeyStatus;
  /** 中转站卡片里配置的 Key */
  key: string | undefined;
  /** 工具现在用的就是中转站卡片 */
  active: boolean;
}

/** 四个工具各自配置的中转站 Key，以及现在是不是在用中转站。 */
export function useToolKeys(): Record<RelayAppId, ToolKeyState> {
  const claudeDesktop = useProvidersQuery("claude-desktop");
  const claude = useProvidersQuery("claude");
  const codex = useProvidersQuery("codex");
  const gemini = useProvidersQuery("gemini");

  return useMemo(() => {
    const byApp = { "claude-desktop": claudeDesktop, claude, codex, gemini };
    return Object.fromEntries(
      RELAY_APPS.map((app) => {
        const query = byApp[app];
        const data = query.data;
        const status: ToolKeyStatus =
          data !== undefined
            ? "ready"
            : query.isError
              ? "error"
              : query.isLoading || query.isFetching
                ? "loading"
                : "unknown";
        if (status !== "ready" || !data) {
          return [
            app,
            {
              status,
              key: undefined,
              active: false,
            },
          ];
        }
        const providers = data.providers ?? {};
        const mode = relayModeOf(app, providers, data.currentProviderId);
        const relay = findRelayProvider(app, providers);
        const inUse =
          mode === "relay" && data.currentProviderId
            ? providers[data.currentProviderId]
            : undefined;
        const source = inUse ?? relay;
        return [
          app,
          {
            status,
            key: source
              ? relayProviderKey(app, source.settingsConfig)
              : undefined,
            active: mode === "relay",
          },
        ];
      }),
    ) as Record<RelayAppId, ToolKeyState>;
  }, [
    claudeDesktop.data,
    claudeDesktop.isError,
    claudeDesktop.isFetching,
    claudeDesktop.isLoading,
    claude.data,
    claude.isError,
    claude.isFetching,
    claude.isLoading,
    codex.data,
    codex.isError,
    codex.isFetching,
    codex.isLoading,
    gemini.data,
    gemini.isError,
    gemini.isFetching,
    gemini.isLoading,
  ]);
}

/** 正在用这把 Key 的工具 */
export function toolsUsingKey(
  toolKeys: Record<RelayAppId, ToolKeyState>,
  key: string,
): RelayAppId[] {
  const normalized = key.trim();
  return RELAY_APPS.filter(
    (app) =>
      toolKeys[app].status === "ready" &&
      toolKeys[app].active &&
      toolKeys[app].key === normalized,
  );
}

/** 配置仍在加载、读取失败或状态未知的工具（不能假定它们没有使用当前 Key） */
export function unreadyToolApps(
  toolKeys: Record<RelayAppId, ToolKeyState>,
): RelayAppId[] {
  return RELAY_APPS.filter((app) => toolKeys[app].status !== "ready");
}

/** 将当前处于中转站模式的工具按 Key 索引，供列表行 O(1) 查找 */
export function buildToolKeysIndex(
  toolKeys: Record<RelayAppId, ToolKeyState>,
): Map<string, RelayAppId[]> {
  const index = new Map<string, RelayAppId[]>();
  for (const app of RELAY_APPS) {
    const state = toolKeys[app];
    if (state.status !== "ready" || !state.active || !state.key) continue;
    const normalized = state.key.trim();
    if (!normalized) continue;
    const existing = index.get(normalized);
    if (existing) {
      existing.push(app);
    } else {
      index.set(normalized, [app]);
    }
  }
  return index;
}
