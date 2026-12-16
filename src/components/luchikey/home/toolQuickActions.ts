import { useCallback, useContext } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { parse as parseToml } from "smol-toml";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  RELAY_DEFAULT_MODELS,
  codexContextWindow,
  type RelayAppId,
} from "@/config/edition";
import { providersApi } from "@/lib/api";
import {
  currentRelayModel,
  findRelayProvider,
  relayModeOf,
} from "@/lib/luchikey/relay";
import { toast } from "@/lib/toast";
import {
  removeCodexTopLevelField,
  setCodexModelName,
  setCodexTopLevelInt,
} from "@/utils/codexConfigUtils";
import { extractErrorMessage } from "@/utils/errorUtils";

export type QuickModelAppId = "codex" | "gemini";

export const QUICK_MODEL_PRESETS: Record<QuickModelAppId, readonly string[]> = {
  codex: [
    RELAY_DEFAULT_MODELS.codex,
    "gpt-5.4",
    "gpt-5.3-codex",
    "gpt-5.2-codex",
    "gpt-5.1-codex-max",
  ],
  gemini: [
    RELAY_DEFAULT_MODELS.gemini,
    "gemini-3.8-pro",
    "gemini-2.5-pro",
    "gemini-2.5-flash",
  ],
};

/** 判定 Codex `config.toml` 当前激活的 model_provider 是否启用了 `supports_websockets = true`。 */
export function isCodexWebSocketEnabled(
  config: string | null | undefined,
): boolean {
  if (typeof config !== "string" || !config.trim()) return false;
  try {
    const parsed = parseToml(config) as Record<string, any>;
    const providerKey =
      typeof parsed.model_provider === "string" && parsed.model_provider.trim()
        ? parsed.model_provider.trim()
        : undefined;
    const providers = parsed.model_providers;
    if (providers && typeof providers === "object") {
      if (providerKey && providers[providerKey]?.supports_websockets === true) {
        return true;
      }
      if (
        !providerKey &&
        Object.values(providers).some(
          (entry: any) => entry?.supports_websockets === true,
        )
      ) {
        return true;
      }
      return false;
    }
  } catch {
    // 非标准 TOML 回退行级扫描
  }
  return /^\s*supports_websockets\s*=\s*true\b/m.test(config);
}

/** 格式化当前命中的镜像域：短展示去掉 `sub2api.` 前缀，悬停保留完整 host。 */
export function formatMirrorDomain(
  originOrHost: string | null | undefined,
): { display: string; full: string } | null {
  const raw = originOrHost?.trim();
  if (!raw) return null;
  let full = raw;
  if (raw.includes("://")) {
    try {
      full = new URL(raw).hostname;
    } catch {
      full = raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
    }
  } else {
    full = raw.replace(/\/.*$/, "").replace(/:\d+$/, "");
  }
  full = full.replace(/\.+$/, "").toLowerCase();
  if (!full) return null;
  const display = full.replace(/^sub2api\./i, "");
  return { display, full };
}

/** 生成首页/命令面板快切模型的候选列表（当前模型置顶，按需合并 Key 白名单与预设）。 */
export function quickModelOptionsFor(
  appId: RelayAppId,
  currentModel?: string,
  allowedModels?: readonly string[] | null,
): string[] {
  if (appId === "claude") return [];
  const seen = new Set<string>();
  const result: string[] = [];
  const push = (model: string | undefined) => {
    const trimmed = model?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    result.push(trimmed);
  };
  push(currentModel);
  if (allowedModels && allowedModels.length > 0) {
    for (const model of allowedModels) push(model);
  } else {
    for (const model of QUICK_MODEL_PRESETS[appId]) push(model);
  }
  return result;
}

export interface QuickModelSwitchResult {
  ok: boolean;
  unchanged?: boolean;
  providerId?: string;
  error?: string;
}

/** 在中转站卡片上快切 Codex / Gemini 默认模型（保留其余配置与 Key）。 */
export async function setRelayProviderModel(
  appId: QuickModelAppId,
  model: string,
): Promise<QuickModelSwitchResult> {
  const normalized = model.trim();
  if (!normalized) return { ok: false, error: "empty_model" };
  try {
    const [providers, current] = await Promise.all([
      providersApi.getAll(appId),
      providersApi.getCurrent(appId),
    ]);
    const target =
      relayModeOf(appId, providers, current) === "relay" && current
        ? providers[current]
        : findRelayProvider(appId, providers);
    if (!target) {
      return { ok: false, error: "relay_not_configured" };
    }
    const existingModel = currentRelayModel(appId, target.settingsConfig);
    if (existingModel === normalized) {
      return { ok: true, unchanged: true, providerId: target.id };
    }
    const settings = target.settingsConfig ?? {};
    let nextSettings: Record<string, any>;
    if (appId === "codex") {
      const currentConfig =
        typeof settings.config === "string" ? settings.config : "";
      let nextConfig = setCodexModelName(currentConfig, normalized);
      const win = codexContextWindow(normalized);
      nextConfig = win
        ? setCodexTopLevelInt(nextConfig, "model_context_window", win)
        : removeCodexTopLevelField(nextConfig, "model_context_window");
      nextSettings = { ...settings, config: nextConfig };
    } else {
      nextSettings = {
        ...settings,
        env: { ...(settings.env ?? {}), GEMINI_MODEL: normalized },
      };
    }
    await providersApi.update(
      { ...target, settingsConfig: nextSettings },
      appId,
    );
    return { ok: true, providerId: target.id };
  } catch (error) {
    return {
      ok: false,
      error: extractErrorMessage(error) || String(error),
    };
  }
}

/** 快切 Codex / Gemini 模型并刷新工具缓存、托盘与提示。 */
export function useQuickModelSwitch() {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  return useCallback(
    async (
      appId: QuickModelAppId,
      model: string,
    ): Promise<QuickModelSwitchResult> => {
      const result = await setRelayProviderModel(appId, model);
      if (queryClient) {
        await queryClient.invalidateQueries({ queryKey: ["providers", appId] });
      }
      try {
        await providersApi.updateTrayMenu();
      } catch {
        // 托盘刷新失败不影响模型切换结果
      }
      const app = APP_DISPLAY_NAME[appId];
      if (!result.ok) {
        if (result.error === "relay_not_configured") {
          toast.info(t("luchikey.switch.noRelay"));
        } else {
          toast.error(
            t("luchikey.dashboard.modelSwitchFailed", {
              app,
              error: result.error ?? t("common.unknown"),
            }),
          );
        }
      } else if (!result.unchanged) {
        toast.success(
          t("luchikey.dashboard.modelSwitched", { app, model: model.trim() }),
          { description: t("luchikey.switch.restartHint"), duration: 5000 },
        );
      }
      return result;
    },
    [queryClient, t],
  );
}
