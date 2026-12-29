import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Gauge, X } from "lucide-react";
import { IconCircleButton, PillButton } from "@/components/luchikey/kit";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { appHas } from "@/config/appSpecs";
import { RELAY_APPS, type RelayAppId } from "@/config/edition";
import { isFeatureEnabled } from "@/config/features";
import { useMountedRef } from "@/hooks/useMountedRef";
import { proxyApi } from "@/lib/api/proxy";
import { useSettingsQuery } from "@/lib/query";
import { proxyKeys } from "@/lib/query/proxy";
import { CLAUDE_DESKTOP_STATUS_QUERY_KEY } from "@/lib/query/queries";
import { toast } from "@/lib/toast";
import type { Settings, VisibleApps } from "@/types";
import { showDesktopRestartableToast } from "@/utils/desktopRestartToast";
import {
  extractErrorMessage,
  formatLocalSwitchError,
} from "@/utils/errorUtils";
import { cn } from "@/lib/utils";
import { maybePromptAutostartForLocalRouting } from "../localRoutingAutostart";
import {
  isPortBindError,
  switchToFreeProxyPortAndStart,
} from "../localRoutingOffer";
import { useToolRelayState } from "./useToolTile";

const DISMISSED_STORAGE_KEY = "luchikey-local-routing-tip-dismissed";
const COLLAPSE_DURATION_MS = 180;

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function prefersReducedMotion(): boolean {
  return Boolean(
    typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
  );
}

interface LocalRoutingTipBannerProps {
  /** 仅展示在侧栏可见的工具；未传时默认按 RELAY_APPS 全量判断 */
  visibleApps?: VisibleApps;
  /** 复用首页共享的本地代理状态，避免重复挂 2s 轮询订阅 */
  proxyRunning?: boolean | null;
  onOpenApp: (app: RelayAppId) => void;
  /** 可选：打开目标工具页并直接切至「本地路由」页签 */
  onOpenAppRoute?: (app: RelayAppId) => void;
}

/**
 * 首页一次性轻量引导：当用户仍以「直连模式」使用中转站时，提示开启本地路由并支持原地一键启用。
 * 外层先完成 dismissed / invitationPending / routing 功能门控，未通过时不挂载内层查询与订阅。
 */
export function LocalRoutingTipBanner({
  visibleApps,
  proxyRunning,
  onOpenApp,
  onOpenAppRoute,
}: LocalRoutingTipBannerProps) {
  const { data: settings } = useSettingsQuery();
  const [dismissed, setDismissed] = useState(readDismissed);

  const invitationPending =
    settings?.localRoutingNoticeConfirmed !== true ||
    settings.codexAutoLocalRoutingPending === true;
  const routingEnabled = isFeatureEnabled(settings, "routing");

  if (dismissed || invitationPending || !routingEnabled) {
    return null;
  }

  return (
    <LocalRoutingTipBannerInner
      settings={settings}
      visibleApps={visibleApps}
      proxyRunning={proxyRunning}
      onOpenApp={onOpenApp}
      onOpenAppRoute={onOpenAppRoute}
      onDismissed={() => setDismissed(true)}
    />
  );
}

function LocalRoutingTipBannerInner({
  settings,
  visibleApps,
  proxyRunning,
  onOpenApp,
  onOpenAppRoute,
  onDismissed,
}: LocalRoutingTipBannerProps & {
  settings: Settings | undefined;
  onDismissed: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const mountedRef = useMountedRef();
  const [collapsing, setCollapsing] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [enableError, setEnableError] = useState<{
    raw: string;
    display: string;
    appId: RelayAppId;
  } | null>(null);
  const busyRef = useRef(false);
  const collapseTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      window.clearTimeout(collapseTimerRef.current);
    };
  }, []);

  const claudeDesktop = useToolRelayState(
    "claude-desktop",
    undefined,
    proxyRunning,
    false,
  );
  const claude = useToolRelayState("claude", undefined, proxyRunning, false);
  const codex = useToolRelayState("codex", undefined, proxyRunning, false);
  const gemini = useToolRelayState("gemini", undefined, proxyRunning, false);

  const stateByApp = {
    "claude-desktop": claudeDesktop,
    claude,
    codex,
    gemini,
  } as const;

  const directTargets = RELAY_APPS.filter((id) => {
    if (visibleApps && visibleApps[id] === false) return false;
    const s = stateByApp[id];
    return s.mode === "relay" && s.appMode === "direct";
  }).map((id) => ({ id, s: stateByApp[id] }));

  const directTarget = directTargets[0];
  if (!directTarget && !collapsing) {
    return null;
  }

  const targetId = directTarget?.id ?? enableError?.appId ?? "codex";
  const targetName = APP_DISPLAY_NAME[targetId];
  const title =
    directTargets.length > 1
      ? t("luchikey.tools.localRoutingTipTitleMulti", {
          app: targetName,
          count: directTargets.length,
          defaultValue: `为 ${targetName} 等 ${directTargets.length} 个工具开启本地路由，请求更快、换线更稳`,
        })
      : t("luchikey.tools.localRoutingTipTitle", {
          app: targetName,
          defaultValue: `为 ${targetName} 开启本地路由，请求更快、换线更稳`,
        });

  const dismiss = () => {
    try {
      window.localStorage.setItem(DISMISSED_STORAGE_KEY, "1");
    } catch {
      // ignore storage errors
    }
    if (prefersReducedMotion()) {
      onDismissed();
      return;
    }
    setCollapsing(true);
    window.clearTimeout(collapseTimerRef.current);
    collapseTimerRef.current = window.setTimeout(() => {
      onDismissed();
    }, COLLAPSE_DURATION_MS);
  };

  const finishEnableSuccess = async (appId: RelayAppId) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: proxyKeys.status }),
      queryClient.invalidateQueries({ queryKey: proxyKeys.takeoverStatus }),
      queryClient.invalidateQueries({ queryKey: proxyKeys.globalConfig }),
      queryClient.invalidateQueries({ queryKey: ["providers", appId] }),
      ...(appId === "claude-desktop"
        ? [
            queryClient.invalidateQueries({
              queryKey: CLAUDE_DESKTOP_STATUS_QUERY_KEY,
            }),
          ]
        : []),
    ]);
    const message = t("luchikey.tools.localRoutingTipEnabled", {
      app: APP_DISPLAY_NAME[appId],
      defaultValue: `已为 ${APP_DISPLAY_NAME[appId]} 开启本地路由`,
    });
    const description = t("luchikey.localRoutingNotice.restartHint");
    if (appHas(appId, "desktopApp")) {
      showDesktopRestartableToast({
        app: appId,
        message,
        t,
        options: { description, duration: 6000, closeButton: true },
        queryClient,
      });
    } else {
      toast.success(message, {
        description,
        duration: 6000,
        closeButton: true,
      });
    }
    if (mountedRef.current) {
      void maybePromptAutostartForLocalRouting(queryClient, t, settings);
    }
  };

  const resolveRouteProviderId = async (
    appId: RelayAppId,
  ): Promise<string | null> => {
    const cached = stateByApp[appId].directProviderId;
    if (cached) return cached;
    try {
      const modeView = await proxyApi.getAppMode(appId);
      return modeView.directProviderId ?? null;
    } catch {
      return null;
    }
  };

  const handleEnable = async () => {
    if (busyRef.current || enabling || !directTarget) return;
    busyRef.current = true;
    setEnabling(true);
    setEnableError(null);
    const appId = directTarget.id;
    try {
      const providerId = await resolveRouteProviderId(appId);
      await proxyApi.setProxyTakeoverForApp(appId, true, false, providerId);
      await finishEnableSuccess(appId);
    } catch (error) {
      const raw = extractErrorMessage(error) || String(error);
      const display =
        formatLocalSwitchError(error, t) ||
        t("common.unknown", { defaultValue: "未知错误" });
      if (mountedRef.current) {
        setEnableError({ raw, display, appId });
        toast.error(
          t("luchikey.localRoutingNotice.failed", { detail: display }),
          { duration: 8000, closeButton: true },
        );
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setEnabling(false);
    }
  };

  const handleSwitchPortAndEnable = async () => {
    if (busyRef.current || enabling) return;
    busyRef.current = true;
    setEnabling(true);
    setEnableError(null);
    const appId = enableError?.appId ?? targetId;
    try {
      const { port } = await switchToFreeProxyPortAndStart();
      const providerId = await resolveRouteProviderId(appId);
      await proxyApi.setProxyTakeoverForApp(appId, true, false, providerId);
      if (mountedRef.current) {
        toast.info(
          t("luchikey.networkSelfCheck.portSwitched", {
            port,
            defaultValue: `已切换到空闲端口 :${port} 并启动本地代理`,
          }),
        );
      }
      await finishEnableSuccess(appId);
    } catch (error) {
      const raw = extractErrorMessage(error) || String(error);
      const display =
        formatLocalSwitchError(error, t) ||
        t("common.unknown", { defaultValue: "未知错误" });
      if (mountedRef.current) {
        setEnableError({ raw, display, appId });
        toast.error(
          t("luchikey.localRoutingNotice.failed", { detail: display }),
          { duration: 8000, closeButton: true },
        );
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setEnabling(false);
    }
  };

  const canOpenTool = !visibleApps || visibleApps[targetId] !== false;
  const openTargetTool = () => {
    if (onOpenAppRoute) {
      onOpenAppRoute(targetId);
    } else {
      onOpenApp(targetId);
    }
  };

  return (
    <div
      data-state={collapsing ? "closing" : "open"}
      onTransitionEnd={(event) => {
        if (event.target === event.currentTarget && collapsing) {
          window.clearTimeout(collapseTimerRef.current);
          onDismissed();
        }
      }}
      className={cn(
        "grid motion-safe:transition-[grid-template-rows,opacity] motion-safe:duration-150",
        collapsing
          ? "pointer-events-none grid-rows-[0fr] opacity-0"
          : "grid-rows-[1fr] opacity-100",
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          role="region"
          aria-label={title}
          data-testid="lk-local-routing-tip"
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[20px] bg-[var(--lk-fill)] py-2.5 pe-2.5 ps-4 forced-colors:border forced-colors:border-[CanvasText]"
        >
          <Gauge
            aria-hidden="true"
            className="lk-icon h-[18px] w-[18px] shrink-0 text-[var(--lk-ink-2)]"
          />
          <div className="min-w-0 flex-[1_1_240px]">
            <p className="m-0 text-[13px] leading-5 text-[var(--lk-ink-1)]">
              <strong className="font-extrabold">{title}</strong>
              <span className="ms-1.5 text-[var(--lk-ink-2)]">
                {t("luchikey.tools.localRoutingTipDesc")}
              </span>
            </p>
            {enableError && (
              <p
                role="alert"
                data-testid="lk-local-routing-tip-error"
                className="m-0 mt-1 text-[12px] leading-4 text-[var(--lk-danger-fg)]"
              >
                {enableError.display}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {enableError && isPortBindError(enableError.raw) ? (
              <PillButton
                variant="outline"
                size="sm"
                loading={enabling}
                data-testid="lk-local-routing-tip-switch-port"
                onClick={() => void handleSwitchPortAndEnable()}
              >
                {t("luchikey.networkSelfCheck.localRoutingSwitchPort", {
                  defaultValue: "改用空闲端口并启动",
                })}
              </PillButton>
            ) : (
              <PillButton
                variant="outline"
                size="sm"
                loading={enabling}
                data-testid="lk-local-routing-tip-enable"
                onClick={() => void handleEnable()}
              >
                {enabling
                  ? t("luchikey.tools.localRoutingTipEnabling", {
                      defaultValue: "正在开启…",
                    })
                  : t("luchikey.tools.localRoutingTipAction")}
              </PillButton>
            )}
            {canOpenTool && (
              <PillButton
                variant="link"
                size="sm"
                disabled={enabling}
                data-testid="lk-local-routing-tip-open-route"
                onClick={openTargetTool}
              >
                {t("luchikey.tools.localRoutingTipOpenTool", {
                  defaultValue: "查看设置",
                })}
              </PillButton>
            )}
            <IconCircleButton
              aria-label={t("luchikey.tools.localRoutingTipDismiss")}
              icon={X}
              variant="ghost"
              size={32}
              disabled={enabling}
              className="hover:bg-[var(--lk-fill-hover)]"
              onClick={dismiss}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
