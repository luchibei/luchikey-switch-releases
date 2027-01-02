import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Zap } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useMountedRef } from "@/hooks/useMountedRef";
import { settingsApi } from "@/lib/api";
import { proxyApi } from "@/lib/api/proxy";
import { providersQueryOptions, useSettingsQuery } from "@/lib/query";
import { proxyKeys, useAppMode } from "@/lib/query/proxy";
import { toast } from "@/lib/toast";
import { reportFrontendError } from "@/lib/frontendLogger";
import { formatLocalSwitchError } from "@/utils/errorUtils";
import { deferPopupsThisSession } from "./notices/noticeSession";
import {
  decideLocalRoutingOffer,
  isCodexCompressionEligibleProvider,
  isPortBindError,
  switchToFreeProxyPortAndStart,
} from "./localRoutingOffer";
import { maybePromptAutostartForLocalRouting } from "./localRoutingAutostart";

/**
 * Codex 本地路由引导（LuchiKey 版）：
 * - 全新安装用户：首次确认欢迎弹窗后会记下 `codexAutoLocalRoutingPending`，在 Codex 激活
 *   LuchiKey 中转站后自动开启一次本地路由（符合条件的大请求自动压缩上传，不弹窗打扰）。
 * - 升级上来的老用户：若 Codex 正在直连 LuchiKey 中转站，只弹一次邀请框询问是否开启；
 *   已在路由 / 聚合模式则静默记成已处理。直连但已走 WebSocket 的不问：
 *   每轮只发新增内容，没有「大请求没压缩」这回事。
 * - 不影响官方账号或其他第三方供应商，也不重复开启或打扰用户。
 */
export function LocalRoutingNotice({
  deferred = false,
  onOpenChange,
  onPendingChange,
}: {
  deferred?: boolean;
  onOpenChange?: (open: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
} = {}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const mountedRef = useMountedRef();
  const { data: settings, isError: settingsError } = useSettingsQuery();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const tRef = useRef(t);
  tRef.current = t;

  const needsDecision =
    settings != null &&
    settings.firstRunNoticeConfirmed === true &&
    (settings.codexAutoLocalRoutingPending === true ||
      settings.localRoutingNoticeConfirmed !== true);

  const { data: mode, isError: modeError } = useAppMode("codex", needsDecision);
  const providersQuery = useQuery({
    ...providersQueryOptions("codex"),
    enabled:
      needsDecision &&
      mode?.mode === "direct" &&
      Boolean(mode.directProviderId),
  });

  const isCodexRelayActive = (() => {
    if (!mode || mode.mode !== "direct" || !mode.directProviderId) {
      return undefined;
    }
    const providers = providersQuery.data?.providers;
    if (!providers) return undefined;
    const activeProvider = providers[mode.directProviderId];
    // 刚新建并切到中转卡时，mode 可能比 providers 列表先刷新；等 refetch 回来再判定
    if (!activeProvider && providersQuery.isFetching) return undefined;
    return isCodexCompressionEligibleProvider(activeProvider);
  })();

  const directProviderId = mode?.directProviderId ?? null;
  const offer = decideLocalRoutingOffer(settings, mode, isCodexRelayActive);
  // 读不出来（旧后端、配置损坏）就当没走 WebSocket，照旧询问
  const { data: codexWebSocket, isPending: codexWebSocketPending } = useQuery({
    queryKey: [...proxyKeys.codexWebSocket, "routing-offer", directProviderId],
    queryFn: () => proxyApi.getCodexWebSocketState(),
    enabled: offer === "ask",
    retry: false,
  });
  const worthAsking =
    offer === "ask" && !codexWebSocketPending && codexWebSocket !== "on";
  const [closed, setClosed] = useState(false);
  const [autoFallbackToAsk, setAutoFallbackToAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [enableError, setEnableError] = useState<string | null>(null);
  const markedRef = useRef(false);
  const autoTriggeredRef = useRef(false);

  const persistSettled = useCallback(async () => {
    const latest = await settingsApi.get().catch(() => settingsRef.current);
    if (!latest) return;
    const {
      webdavSync: _webdavSync,
      codexAutoLocalRoutingPending: _pending,
      ...rest
    } = latest;
    await settingsApi.save({
      ...rest,
      localRoutingNoticeConfirmed: true,
    });
    await queryClient.invalidateQueries({ queryKey: ["settings"] });
  }, [queryClient]);

  // Codex 已经在本地路由 / 聚合里：静默记成已处理，不打扰
  useEffect(() => {
    if (offer !== "mark" || markedRef.current) return;
    markedRef.current = true;
    void persistSettled().catch((error) =>
      reportFrontendError(
        "[LocalRoutingNotice] Failed to save localRoutingNoticeConfirmed",
        error,
      ),
    );
  }, [offer, persistSettled]);

  // 全新安装用户首次启用 LuchiKey Codex：静默自动接入本地路由；仅接管成功后才落盘已处理标志，失败回退为交互引导
  useEffect(() => {
    if (offer !== "auto" || !directProviderId || autoTriggeredRef.current) {
      return;
    }
    autoTriggeredRef.current = true;
    void (async () => {
      try {
        await proxyApi.setProxyTakeoverForApp(
          "codex",
          true,
          false,
          directProviderId,
        );
      } catch (error) {
        reportFrontendError(
          "[LocalRoutingNotice] Auto-enable Codex local routing for new install failed; falling back to interactive prompt",
          error,
        );
        if (mountedRef.current) {
          setAutoFallbackToAsk(true);
        }
        return;
      }
      markedRef.current = true;
      try {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: proxyKeys.status }),
          queryClient.invalidateQueries({ queryKey: proxyKeys.takeoverStatus }),
          queryClient.invalidateQueries({ queryKey: ["providers", "codex"] }),
        ]);
        if (mountedRef.current) {
          toast.info(tRef.current("luchikey.localRoutingNotice.autoEnabled"), {
            description: tRef.current(
              "luchikey.localRoutingNotice.restartHint",
            ),
            duration: 6000,
            closeButton: true,
          });
        }
        await persistSettled();
        if (mountedRef.current) {
          void maybePromptAutostartForLocalRouting(
            queryClient,
            tRef.current,
            settingsRef.current,
          );
        }
      } catch (saveError) {
        reportFrontendError(
          "[LocalRoutingNotice] Failed to clear codexAutoLocalRoutingPending",
          saveError,
        );
      }
    })();
  }, [directProviderId, mountedRef, offer, persistSettled, queryClient]);

  const isOpen = !closed && !deferred && (worthAsking || autoFallbackToAsk);
  const isDecisionPending =
    !closed &&
    !isOpen &&
    (settings == null
      ? !settingsError
      : needsDecision &&
        (mode === undefined
          ? !modeError
          : mode.mode === "direct" &&
              Boolean(mode.directProviderId) &&
              isCodexRelayActive === undefined
            ? !providersQuery.isError
            : offer === "ask"
              ? codexWebSocketPending
              : offer === "auto" && !markedRef.current && !autoFallbackToAsk));

  // 邀请弹窗打开时顺延同会话的公告弹窗，避免两个模态框叠在一起
  useEffect(() => {
    onOpenChange?.(isOpen);
    if (isOpen) {
      deferPopupsThisSession();
    }
  }, [isOpen, onOpenChange]);

  useEffect(() => {
    onPendingChange?.(isDecisionPending);
  }, [isDecisionPending, onPendingChange]);

  useEffect(() => {
    return () => {
      onOpenChange?.(false);
      onPendingChange?.(false);
    };
  }, [onOpenChange, onPendingChange]);

  const handleLater = async () => {
    if (busy || markedRef.current) return;
    markedRef.current = true;
    setClosed(true);
    try {
      await persistSettled();
    } catch (error) {
      reportFrontendError(
        "[LocalRoutingNotice] Failed to save localRoutingNoticeConfirmed",
        error,
      );
    }
  };

  const finishEnabled = async () => {
    // 先标 markedRef 防止 invalidateQueries 把 offer 切到 "mark" 时重复写设置
    markedRef.current = true;
    if (mountedRef.current) {
      setEnableError(null);
      setClosed(true);
    }
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: proxyKeys.status }),
        queryClient.invalidateQueries({ queryKey: proxyKeys.takeoverStatus }),
        queryClient.invalidateQueries({ queryKey: proxyKeys.globalConfig }),
        queryClient.invalidateQueries({ queryKey: ["providers", "codex"] }),
      ]);
      if (mountedRef.current) {
        toast.success(tRef.current("luchikey.localRoutingNotice.enabled"), {
          description: tRef.current("luchikey.localRoutingNotice.restartHint"),
          duration: 6000,
          closeButton: true,
        });
      }
      await persistSettled();
      if (mountedRef.current) {
        void maybePromptAutostartForLocalRouting(
          queryClient,
          tRef.current,
          settingsRef.current,
        );
      }
    } catch (error) {
      reportFrontendError(
        "[LocalRoutingNotice] Failed to persist localRoutingNoticeConfirmed",
        error,
      );
    } finally {
      if (mountedRef.current) {
        setBusy(false);
      }
    }
  };

  const handleEnable = async () => {
    if (busy || !directProviderId) return;
    setBusy(true);
    setEnableError(null);
    try {
      await proxyApi.setProxyTakeoverForApp(
        "codex",
        true,
        false,
        directProviderId,
      );
    } catch (error) {
      // 没开成就不记已处理，并保留弹窗显示原因（端口冲突时支持一键改用空闲端口）
      const detail =
        formatLocalSwitchError(error, tRef.current) ||
        tRef.current("common.unknown", { defaultValue: "未知错误" });
      if (mountedRef.current) {
        toast.error(
          tRef.current("luchikey.localRoutingNotice.failed", { detail }),
        );
        setEnableError(detail);
        setBusy(false);
      }
      return;
    }
    await finishEnabled();
  };

  const handleSwitchPortAndEnable = async () => {
    if (busy || !directProviderId) return;
    setBusy(true);
    setEnableError(null);
    try {
      const { port } = await switchToFreeProxyPortAndStart();
      await proxyApi.setProxyTakeoverForApp(
        "codex",
        true,
        false,
        directProviderId,
      );
      if (mountedRef.current) {
        toast.info(
          tRef.current("luchikey.networkSelfCheck.portSwitched", {
            port,
            defaultValue: `已切换到空闲端口 :${port} 并启动本地代理`,
          }),
        );
      }
    } catch (error) {
      const detail =
        formatLocalSwitchError(error, tRef.current) ||
        tRef.current("common.unknown", { defaultValue: "未知错误" });
      if (mountedRef.current) {
        toast.error(
          tRef.current("luchikey.localRoutingNotice.failed", { detail }),
        );
        setEnableError(detail);
        setBusy(false);
      }
      return;
    }
    await finishEnabled();
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !busy) void handleLater();
      }}
    >
      <DialogContent className="max-w-md" zIndex="top">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Zap className="h-5 w-5 text-fg-1" />
            {t("luchikey.localRoutingNotice.title")}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3 px-6 py-5">
          <DialogDescription className="whitespace-pre-line leading-relaxed">
            {t("luchikey.localRoutingNotice.body")}
          </DialogDescription>
          {enableError && (
            <p
              role="alert"
              data-testid="local-routing-error"
              className="m-0 rounded-md border border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-danger-soft px-3 py-2 text-xs text-danger-text"
            >
              {t("luchikey.localRoutingNotice.failed", { detail: enableError })}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => void handleLater()}
            disabled={busy}
          >
            {t("luchikey.localRoutingNotice.later")}
          </Button>
          {enableError && isPortBindError(enableError) && (
            <Button
              variant="neutral"
              data-testid="local-routing-switch-port"
              onClick={() => void handleSwitchPortAndEnable()}
              disabled={busy}
            >
              {t("luchikey.networkSelfCheck.localRoutingSwitchPort", {
                defaultValue: "改用空闲端口并启动",
              })}
            </Button>
          )}
          <Button onClick={() => void handleEnable()} disabled={busy}>
            {t("luchikey.localRoutingNotice.enable")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
