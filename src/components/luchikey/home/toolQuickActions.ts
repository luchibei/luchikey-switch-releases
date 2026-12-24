import { useCallback, useContext } from "react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { RELAY_DEFAULT_MODELS, type RelayAppId } from "@/config/edition";
import { providersApi } from "@/lib/api";
import {
  checkRelayKey,
  currentRelayModel,
  findRelayProvider,
  relayModeOf,
  withCodexModel,
} from "@/lib/luchikey/relay";
import { toast } from "@/lib/toast";
import { showDesktopRestartableToast } from "@/utils/desktopRestartToast";
import { extractErrorMessage } from "@/utils/errorUtils";
import { useOptionalRelayAccount } from "../account/RelayAccountProvider";

export type QuickModelAppId = "codex" | "gemini";

/** 读不到这把 Key 的模型列表时的候选 */
export const QUICK_MODEL_PRESETS: Record<QuickModelAppId, readonly string[]> = {
  codex: [
    RELAY_DEFAULT_MODELS.codex,
    "gpt-6.3-astra",
    "gpt-6.1-sol",
    "gpt-6.2-astra",
    "gpt-5.6-sol",
  ],
  gemini: [RELAY_DEFAULT_MODELS.gemini, "gemini-4-hydrogen", "gemini-4-neon"],
};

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

/** 主力系列在前，同系列新版本在前（按数字比较：gpt-6.10 排在 gpt-6.9 前面） */
function newestFirst(models: readonly string[]): string[] {
  const main = (model: string) => /^(gpt|gemini)-/i.test(model);
  return [...models].sort(
    (a, b) =>
      Number(main(b)) - Number(main(a)) ||
      b.localeCompare(a, "en", { numeric: true }),
  );
}

/**
 * 首页/命令面板快切模型的候选列表：当前模型置顶，后面是这把 Key 真能用的模型
 * （`available`，见 `useQuickModelOptions`）；还不知道时用预设。
 */
export function quickModelOptionsFor(
  appId: RelayAppId,
  currentModel?: string,
  available?: readonly string[] | null,
): string[] {
  if (appId === "claude" || appId === "claude-desktop") return [];
  const seen = new Set<string>();
  const result: string[] = [];
  const push = (model: string | undefined) => {
    const trimmed = model?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    result.push(trimmed);
  };
  push(currentModel);
  if (available && available.length > 0) {
    for (const model of newestFirst(available)) push(model);
  } else {
    for (const model of QUICK_MODEL_PRESETS[appId]) push(model);
  }
  return result;
}

const KEY_MODELS_STALE_MS = 10 * 60_000;

/** 打开快切菜单（`open`）时才向中转站要这把 Key 的模型列表；要不到就用预设。 */
export function useQuickModelOptions(
  appId: RelayAppId,
  currentModel: string | undefined,
  apiKey: string | undefined,
  open: boolean,
): { options: string[]; loading: boolean } {
  const effectiveOrigin =
    useOptionalRelayAccount()?.status?.effectiveOrigin ?? undefined;
  const query = useQuery({
    queryKey: ["luchikey-relay", "quick-models", apiKey, effectiveOrigin ?? ""],
    queryFn: async () => {
      const key = apiKey ?? "";
      const check = effectiveOrigin
        ? await checkRelayKey(key, effectiveOrigin)
        : await checkRelayKey(key);
      if (check.status !== "ok") throw new Error(check.status);
      return check.catalog;
    },
    enabled:
      open &&
      appId !== "claude" &&
      appId !== "claude-desktop" &&
      Boolean(apiKey),
    staleTime: KEY_MODELS_STALE_MS,
    retry: false,
  });
  const available =
    appId === "claude" || appId === "claude-desktop"
      ? undefined
      : query.data?.[appId];
  return {
    options: quickModelOptionsFor(appId, currentModel, available),
    loading: query.isLoading,
  };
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
      const nextConfig = withCodexModel(currentConfig, normalized);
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
        showDesktopRestartableToast({
          app: appId,
          message: t("luchikey.dashboard.modelSwitched", {
            app,
            model: model.trim(),
          }),
          t,
          options: {
            description: t("luchikey.switch.restartHint"),
            duration: 5000,
          },
          queryClient: queryClient ?? undefined,
        });
      }
      return result;
    },
    [queryClient, t],
  );
}
