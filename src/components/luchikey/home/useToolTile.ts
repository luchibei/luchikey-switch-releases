import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import { proxyApi } from "@/lib/api/proxy";
import type { RelayAppId } from "@/config/edition";
import { useTauriEvent } from "@/hooks/useTauriEvent";
import { useProvidersQuery } from "@/lib/query";
import { proxyKeys, useAppMode } from "@/lib/query/proxy";
import type { AppMode, CodexWebSocketState } from "@/types/proxy";
import {
  currentRelayModel,
  findRelayProvider,
  isCodexRelayImageEnabled,
  relayModeOf,
  type RelayMode,
} from "@/lib/luchikey/relay";
import { relayProviderKey } from "@/lib/luchikey/keyTools";
import { toast } from "@/lib/toast";
import { formatLocalSwitchError } from "@/utils/errorUtils";
import { useRelaySwitch } from "../useRelayActions";

export type SwitchTarget = "relay" | "official";

/** 意外的切换错误多停一会，看得清原因（和 useRelaySwitch 的失败提示一致） */
const SWITCH_ERROR_TOAST_MS = 8000;

interface ToolRelayState {
  /** 还在读这个工具的供应商列表 */
  isLoading: boolean;
  /** 现在用的是中转站、官方账号还是别的 */
  mode: RelayMode;
  /** 有指向中转站的卡片（配过中转站） */
  configured: boolean;
  /** 正在用的 Key 是账号里的哪一把，还没登录或认不出时为空 */
  configuredKey: string | undefined;
  /**
   * 中转站卡片上的 Key 认出来是账号里的哪一把（没登录或认不出时为空）。正在用中转站时看的是
   * 正在用的那张卡（可能不止一张中转站卡片），否则看切过去时会用的那张。
   */
  accountKey: RelayApiKey | undefined;
  /** 正在用中转站，但卡片上的 Key 不是当前账号的 */
  keyNotYours: boolean;
  /** 中转站卡片上的模型（Claude Code 自己挑模型，没有） */
  model: string | undefined;
  /** Codex 中转站卡片是否已启用原生生图扩展 */
  codexImageEnabled: boolean;
  /** Codex 现在走不走 WebSocket、能不能升级（按 `config.toml` 的实际内容，读到之前为空） */
  codexWebSocket: CodexWebSocketState | undefined;
  /** 该工具当前的路由模式（直连 / 本地路由 / 聚合） */
  appMode: AppMode | undefined;
  /** 直连模式下当前指向的供应商 ID（供原地一键切入本地路由复用） */
  directProviderId: string | null | undefined;
  /** 本地代理（15721）是否正在运行 */
  proxyRunning: boolean | undefined;
}

/** 首页提升的共享本地代理状态查询（复用根组件 App 的 2s 轮询，不额外挂轮询定时器） */
export function useSharedProxyRunning(): boolean | undefined {
  const { data } = useQuery({
    queryKey: proxyKeys.status,
    queryFn: () => proxyApi.getProxyStatus(),
    refetchInterval: false,
    placeholderData: (previousData) => previousData,
    select: (status) => status.running,
  });
  return data;
}

/** 读本机的供应商配置，看这个工具和中转站的关系。accountKeys 只有登录了才有。 */
export function useToolRelayState(
  appId: RelayAppId,
  accountKeys: RelayApiKey[] | undefined,
  proxyRunningOverride?: boolean | null,
  listenWsChanged = true,
): ToolRelayState {
  const { data, isLoading } = useProvidersQuery(appId);
  const { data: appModeView } = useAppMode(appId);
  const ownProxyStatus = useQuery({
    queryKey: proxyKeys.status,
    queryFn: () => proxyApi.getProxyStatus(),
    enabled: proxyRunningOverride === undefined,
    refetchInterval: false,
    placeholderData: (previousData) => previousData,
    select: (status) => status.running,
  });
  const proxyRunning =
    proxyRunningOverride === undefined
      ? ownProxyStatus.data
      : (proxyRunningOverride ?? undefined);
  const providers = data?.providers ?? {};
  const mode = relayModeOf(appId, providers, data?.currentProviderId);
  const relayProvider = findRelayProvider(appId, providers);
  // 切换供应商、换 Key、进出本地路由都会改写 config.toml（由 useRelayActions 与 codex-websocket-changed 事件负责失效）
  const { data: codexWebSocket } = useQuery({
    queryKey: [...proxyKeys.codexWebSocket, appModeView?.mode ?? "direct"],
    queryFn: () => proxyApi.getCodexWebSocketState(),
    enabled: appId === "codex" && mode === "relay",
    staleTime: 30_000,
    placeholderData: (previousData) => previousData,
  });
  // 后台核对网络后会自己开关 WebSocket，供应商列表不变
  const queryClient = useQueryClient();
  useTauriEvent(
    "codex-websocket-changed",
    () => {
      void queryClient.invalidateQueries({
        queryKey: proxyKeys.codexWebSocket,
      });
    },
    listenWsChanged && appId === "codex",
  );
  const inUse =
    mode === "relay" && data?.currentProviderId
      ? providers[data.currentProviderId]
      : undefined;
  const keySource = inUse ?? relayProvider;
  const configuredKey = keySource
    ? relayProviderKey(appId, keySource.settingsConfig)
    : undefined;
  const accountKey =
    configuredKey && accountKeys
      ? accountKeys.find((key) => key.key === configuredKey)
      : undefined;
  return {
    isLoading,
    mode,
    configured: relayProvider !== undefined,
    configuredKey,
    accountKey,
    keyNotYours:
      mode === "relay" &&
      accountKeys !== undefined &&
      configuredKey !== undefined &&
      accountKey === undefined,
    model: keySource
      ? currentRelayModel(appId, keySource.settingsConfig)
      : undefined,
    codexImageEnabled:
      appId === "codex" ? isCodexRelayImageEnabled(keySource) : false,
    codexWebSocket: mode === "relay" ? codexWebSocket : undefined,
    appMode: appModeView?.mode,
    directProviderId: appModeView?.directProviderId,
    proxyRunning,
  };
}

/**
 * 「中转站 | 官方」开关的动作：切到中转站但还没配置时转去配置；切换进行中记住切向哪一边
 * （开关上转圈、整组禁用）。切换结果由 useRelaySwitch 提示（含重启生效的说明）。
 */
export function useToolSwitch(
  appId: RelayAppId,
  state: Pick<ToolRelayState, "mode" | "configured">,
  onSetUp: (appId: RelayAppId) => void,
) {
  const { t } = useTranslation();
  const switchMode = useRelaySwitch();
  const [busy, setBusy] = useState<SwitchTarget | null>(null);
  const busyRef = useRef(false);

  const switchTo = async (target: SwitchTarget) => {
    if (busyRef.current || busy || state.mode === target) return;
    if (target === "relay" && !state.configured) {
      onSetUp(appId);
      return;
    }
    busyRef.current = true;
    setBusy(target);
    try {
      await switchMode(appId, target);
    } catch (error) {
      // 走到这里是意外（如刷新列表出错）：useRelaySwitch 没来得及提示，这里告诉用户
      toast.error(
        t("luchikey.switch.failed", {
          app: APP_DISPLAY_NAME[appId],
          error: formatLocalSwitchError(error, t) || String(error),
        }),
        { duration: SWITCH_ERROR_TOAST_MS, closeButton: true },
      );
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  return { busy, switchTo };
}
