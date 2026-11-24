import { useProvidersQuery } from "@/lib/query";
import { RELAY_APPS, type RelayAppId } from "@/config/edition";
import { findRelayProvider, relayModeOf } from "@/lib/luchikey/relay";
import { relayProviderKey } from "@/lib/luchikey/keyTools";

export interface ToolKeyState {
  /** 中转站卡片里配置的 Key */
  key: string | undefined;
  /** 工具现在用的就是中转站卡片 */
  active: boolean;
}

/** 三个工具各自配置的中转站 Key，以及现在是不是在用中转站。 */
export function useToolKeys(): Record<RelayAppId, ToolKeyState> {
  const claude = useProvidersQuery("claude").data;
  const codex = useProvidersQuery("codex").data;
  const gemini = useProvidersQuery("gemini").data;
  const byApp = { claude, codex, gemini };
  return Object.fromEntries(
    RELAY_APPS.map((app) => {
      const data = byApp[app];
      const providers = data?.providers ?? {};
      const relay = findRelayProvider(app, providers);
      return [
        app,
        {
          key: relay ? relayProviderKey(app, relay.settingsConfig) : undefined,
          active:
            relayModeOf(app, providers, data?.currentProviderId) === "relay",
        },
      ];
    }),
  ) as Record<RelayAppId, ToolKeyState>;
}

/** 正在用这把 Key 的工具 */
export function toolsUsingKey(
  toolKeys: Record<RelayAppId, ToolKeyState>,
  key: string,
): RelayAppId[] {
  return RELAY_APPS.filter(
    (app) => toolKeys[app].active && toolKeys[app].key === key,
  );
}
