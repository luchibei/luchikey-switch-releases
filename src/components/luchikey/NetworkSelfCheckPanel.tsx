import { useCallback, useContext, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { QueryClientContext } from "@tanstack/react-query";
import { z } from "zod";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Compass,
  Copy,
  Loader2,
  Pin,
  Play,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMountedRef } from "@/hooks/useMountedRef";
import { copyText } from "@/lib/clipboard";
import {
  runNetworkSelfCheck,
  type NetworkSelfCheckReport,
} from "@/lib/api/networkSelfCheck";
import { proxyApi } from "@/lib/api/proxy";
import {
  relayAccountApi,
  type RelayAccountStatus,
} from "@/lib/api/relayAccount";
import { relayCall, str } from "@/lib/api/relayGateway";
import { formatDateTime } from "@/lib/luchikey/format";
import { setPreferredRelayOrigin } from "@/lib/luchikey/preferredRelayOrigin";
import { proxyKeys } from "@/lib/query/proxy";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";
import { relayQueryKeys } from "./account/queries";
import { useOptionalRelayAccount } from "./account/RelayAccountProvider";
import { switchToFreeProxyPortAndStart } from "./localRoutingOffer";

const RegionalPreferredEndpointSchema = z
  .object({
    region: str(),
    preferred_endpoint: str(),
  })
  .transform((d) => ({
    region: d.region.trim(),
    preferredEndpoint: d.preferred_endpoint.trim(),
  }));

export type RegionalPreferredEndpoint = z.output<
  typeof RegionalPreferredEndpointSchema
>;

function isSafeHttpsEndpoint(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * 基于结构化字段在前端拼装本地化自检摘要（保留 `report.summary` 原文给诊断导出，不覆盖）。
 */
export function buildLocalizedSelfCheckSummary(
  report: NetworkSelfCheckReport,
  t: TFunction,
): string {
  const okCount = report.origins.filter((o) => o.ok).length;
  const totalCount = report.origins.length;
  const parts: string[] = [];

  if (report.preferredOrigin) {
    parts.push(
      t("luchikey.networkSelfCheck.summaryMirrorsPreferred", {
        ok: okCount,
        total: totalCount,
        origin: report.preferredOrigin,
      }),
    );
  } else {
    parts.push(
      t("luchikey.networkSelfCheck.summaryMirrors", {
        ok: okCount,
        total: totalCount,
      }),
    );
  }

  if (report.proxyRunning) {
    if (report.loopbackReachable && !report.loopbackConflict) {
      parts.push(
        t("luchikey.networkSelfCheck.summaryProxyOk", {
          port: report.proxyPort,
        }),
      );
    } else if (report.loopbackConflict) {
      parts.push(
        t("luchikey.networkSelfCheck.summaryProxyLoopbackConflict", {
          port: report.proxyPort,
          reason: report.loopbackConflict,
        }),
      );
    } else {
      parts.push(
        t("luchikey.networkSelfCheck.summaryProxyUnreachable", {
          port: report.proxyPort,
        }),
      );
    }
  } else if (report.loopbackConflict) {
    parts.push(
      t("luchikey.networkSelfCheck.summaryProxyStoppedConflict", {
        reason: report.loopbackConflict,
      }),
    );
  } else {
    parts.push(
      t("luchikey.networkSelfCheck.summaryProxyStopped", {
        port: report.proxyPort,
      }),
    );
  }

  if (report.wsProbeOk === true) {
    parts.push(t("luchikey.networkSelfCheck.summaryWsOk"));
  } else if (report.wsProbeOk === false) {
    parts.push(
      report.wsProbeError
        ? t("luchikey.networkSelfCheck.summaryWsErrorWithReason", {
            error: report.wsProbeError,
          })
        : t("luchikey.networkSelfCheck.summaryWsError"),
    );
  }

  return parts.join(t("luchikey.networkSelfCheck.summarySeparator"));
}

function localizedRegionLabel(region: string, t: TFunction): string {
  const normalized = region.trim().toLowerCase();
  if (normalized === "shanghai") {
    return t("luchikey.networkSelfCheck.regionShanghai");
  }
  return region.trim();
}

function redactSystemProxy(raw: string | null): string {
  if (!raw) return "none";
  // 脱敏可能内嵌在代理 URL 里的凭据 `scheme://user:pass@host`
  return raw.replace(/:\/\/[^/@\s]+@/g, "://***@");
}

/** 构造可供用户发给客服的脱敏诊断摘要（绝不包含 API Key、Cookie 或代理凭据）。 */
export function buildSanitizedSelfCheckSummary(
  report: NetworkSelfCheckReport,
  t: TFunction,
): string {
  const lines = [
    `CheckedAt: ${report.checkedAt}`,
    `Summary: ${buildLocalizedSelfCheckSummary(report, t)}`,
    `LocalProxy: 127.0.0.1:${report.proxyPort} running=${report.proxyRunning} loopback=${report.loopbackReachable}${report.loopbackConflict ? ` conflict=${report.loopbackConflict}` : ""}`,
    `SystemProxy: ${redactSystemProxy(report.systemProxyDetected)}`,
    `WebSocket: ${report.wsProbeOk === true ? `ok (${report.wsProbeLatencyMs ?? 0}ms)` : report.wsProbeOk === false ? `failed (${report.wsProbeError ?? "unknown"})` : "skipped"}`,
    ...report.origins.map(
      (item) =>
        `Mirror ${item.origin}: ${item.ok ? `ok HTTP ${item.statusCode ?? 200} ${item.latencyMs ?? 0}ms` : `fail ${item.error ?? (item.statusCode ? `HTTP ${item.statusCode}` : "error")}`}`,
    ),
  ];
  return lines.join("\n");
}

interface NetworkSelfCheckPanelProps {
  /** 紧凑内联（用于关于页操作栏下方）或卡片块（用于设置 → 高级） */
  variant?: "inline" | "card";
  /** 外层弹窗已渲染独立标题和说明时隐藏重复页头 */
  hideHeader?: boolean;
  /** 作为独立对话框渲染时开启 role="dialog" 与 Escape 关闭 */
  asDialog?: boolean;
  /** 关闭回调（支持 Escape 键盘关闭，对齐 CommandPalette 规范） */
  onClose?: () => void;
}

/**
 * 一键网络/代理冲突自检面板（P1-15）：
 * 并发探测 LuchiKey 全镜像域、本地代理 15721、环回劫持、系统代理、WS 连通性与区域推荐域。
 */
export function NetworkSelfCheckPanel({
  variant = "inline",
  hideHeader = false,
  asDialog = false,
  onClose,
}: NetworkSelfCheckPanelProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const relayAccount = useOptionalRelayAccount();
  const [running, setRunning] = useState(false);
  const [repairBusy, setRepairBusy] = useState<
    null | "pin" | "proxy" | "port" | "copy"
  >(null);
  const runningRef = useRef(false);
  const repairBusyRef = useRef(false);
  const mountedRef = useMountedRef();
  const [report, setReport] = useState<NetworkSelfCheckReport | null>(null);
  const [regionalHint, setRegionalHint] =
    useState<RegionalPreferredEndpoint | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleRun = useCallback(
    async (source: "manual" | "repair" = "manual") => {
      if (!mountedRef.current || runningRef.current) return;
      if (source === "manual" && repairBusyRef.current) return;
      runningRef.current = true;
      setRunning(true);
      setError(null);
      try {
        const [next, regional] = await Promise.all([
          runNetworkSelfCheck(),
          relayCall(
            "network.preferredEndpoint",
            RegionalPreferredEndpointSchema,
          ).catch(() => null),
        ]);
        if (!mountedRef.current) return;
        setReport(next);
        setRegionalHint(
          regional &&
            regional.preferredEndpoint &&
            isSafeHttpsEndpoint(regional.preferredEndpoint)
            ? regional
            : null,
        );
      } catch (err) {
        if (!mountedRef.current) return;
        setReport(null);
        setRegionalHint(null);
        setError(extractErrorMessage(err) || String(err));
      } finally {
        runningRef.current = false;
        if (mountedRef.current) setRunning(false);
      }
    },
    [mountedRef],
  );

  const recommendedOrigin =
    report?.fastestOrigin ?? report?.preferredOrigin ?? null;
  const currentPinnedOrigin = relayAccount?.status?.preferredOrigin ?? null;
  const recommendedAlreadyPinned =
    Boolean(recommendedOrigin) && currentPinnedOrigin === recommendedOrigin;

  const handlePinMirror = useCallback(async () => {
    const origin = recommendedOrigin;
    if (
      !origin ||
      recommendedAlreadyPinned ||
      runningRef.current ||
      repairBusyRef.current
    ) {
      return;
    }
    repairBusyRef.current = true;
    setRepairBusy("pin");
    try {
      const nextStatus = await relayAccountApi.setPreferredOrigin(origin);
      setPreferredRelayOrigin(nextStatus?.effectiveOrigin ?? origin);
      if (nextStatus && !nextStatus.transientSnapshot) {
        queryClient?.setQueryData(relayQueryKeys.status, nextStatus);
      } else if (nextStatus) {
        queryClient?.setQueryData<RelayAccountStatus | undefined>(
          relayQueryKeys.status,
          (current) =>
            current
              ? {
                  ...current,
                  effectiveOrigin: nextStatus.effectiveOrigin,
                  preferredOrigin: nextStatus.preferredOrigin,
                  availableOrigins: nextStatus.availableOrigins,
                }
              : current,
        );
      }
      relayAccount?.dismissGatewayError?.();
      await queryClient?.invalidateQueries({
        queryKey: relayQueryKeys.status,
      });
      toast.success(
        t("luchikey.networkSelfCheck.mirrorPinned", {
          origin,
          defaultValue: `已固定推荐镜像：${origin}`,
        }),
      );
    } catch (err) {
      toast.error(
        t("luchikey.networkSelfCheck.mirrorPinFailed", {
          error: extractErrorMessage(err) || String(err),
          defaultValue: `固定镜像失败：${extractErrorMessage(err) || String(err)}`,
        }),
      );
    } finally {
      repairBusyRef.current = false;
      if (mountedRef.current) setRepairBusy(null);
    }
  }, [
    mountedRef,
    queryClient,
    recommendedAlreadyPinned,
    recommendedOrigin,
    relayAccount,
    t,
  ]);

  const handleResetMirrorAuto = useCallback(async () => {
    if (runningRef.current || repairBusyRef.current) return;
    repairBusyRef.current = true;
    setRepairBusy("pin");
    try {
      const nextStatus = await relayAccountApi.setPreferredOrigin(null);
      setPreferredRelayOrigin(nextStatus?.effectiveOrigin ?? null);
      if (nextStatus && !nextStatus.transientSnapshot) {
        queryClient?.setQueryData(relayQueryKeys.status, nextStatus);
      } else if (nextStatus) {
        queryClient?.setQueryData<RelayAccountStatus | undefined>(
          relayQueryKeys.status,
          (current) =>
            current
              ? {
                  ...current,
                  effectiveOrigin: nextStatus.effectiveOrigin,
                  preferredOrigin: nextStatus.preferredOrigin,
                  availableOrigins: nextStatus.availableOrigins,
                }
              : current,
        );
      }
      relayAccount?.dismissGatewayError?.();
      await queryClient?.invalidateQueries({
        queryKey: relayQueryKeys.status,
      });
      toast.success(
        t("luchikey.networkSelfCheck.mirrorResetAuto", {
          defaultValue: "已切回自动选线",
        }),
      );
    } catch (err) {
      toast.error(
        t("luchikey.networkSelfCheck.mirrorPinFailed", {
          error: extractErrorMessage(err) || String(err),
          defaultValue: `切回自动选线失败：${extractErrorMessage(err) || String(err)}`,
        }),
      );
    } finally {
      repairBusyRef.current = false;
      if (mountedRef.current) setRepairBusy(null);
    }
  }, [mountedRef, queryClient, relayAccount, t]);

  const handleStartProxy = useCallback(async () => {
    if (!report || runningRef.current || repairBusyRef.current) return;
    repairBusyRef.current = true;
    setRepairBusy("proxy");
    try {
      const info = await proxyApi.startProxyServer();
      await queryClient?.invalidateQueries({ queryKey: proxyKeys.status });
      toast.success(
        t("luchikey.networkSelfCheck.proxyStarted", {
          port: info?.port ?? report.proxyPort,
          defaultValue: `本地代理已启动（:${info?.port ?? report.proxyPort}）`,
        }),
      );
      await handleRun("repair");
    } catch (err) {
      toast.error(
        t("luchikey.networkSelfCheck.proxyStartFailed", {
          error: extractErrorMessage(err) || String(err),
          defaultValue: `启动本地代理失败：${extractErrorMessage(err) || String(err)}`,
        }),
      );
    } finally {
      repairBusyRef.current = false;
      if (mountedRef.current) setRepairBusy(null);
    }
  }, [handleRun, mountedRef, queryClient, report, t]);

  const handleSwitchFreePort = useCallback(async () => {
    if (!report || runningRef.current || repairBusyRef.current) return;
    repairBusyRef.current = true;
    setRepairBusy("port");
    try {
      const { port } = await switchToFreeProxyPortAndStart(report.proxyPort);
      await Promise.all([
        queryClient?.invalidateQueries({ queryKey: proxyKeys.status }),
        queryClient?.invalidateQueries({ queryKey: proxyKeys.globalConfig }),
      ]);
      toast.success(
        t("luchikey.networkSelfCheck.portSwitched", {
          port,
          defaultValue: `已切换到空闲端口 :${port} 并启动本地代理`,
        }),
      );
      await handleRun("repair");
    } catch (err) {
      toast.error(
        t("luchikey.networkSelfCheck.portSwitchFailed", {
          error: extractErrorMessage(err) || String(err),
          defaultValue: `自动切换空闲端口失败：${extractErrorMessage(err) || String(err)}`,
        }),
      );
    } finally {
      repairBusyRef.current = false;
      if (mountedRef.current) setRepairBusy(null);
    }
  }, [handleRun, mountedRef, queryClient, report, t]);

  const handleCopySummary = useCallback(async () => {
    if (!report || runningRef.current || repairBusyRef.current) return;
    repairBusyRef.current = true;
    setRepairBusy("copy");
    try {
      await copyText(buildSanitizedSelfCheckSummary(report, t));
      toast.success(
        t("luchikey.networkSelfCheck.summaryCopied", {
          defaultValue: "已复制脱敏诊断摘要",
        }),
      );
    } catch (err) {
      toast.error(
        t("luchikey.networkSelfCheck.copySummaryFailed", {
          error: extractErrorMessage(err) || String(err),
          defaultValue: `复制诊断摘要失败：${extractErrorMessage(err) || String(err)}`,
        }),
      );
    } finally {
      repairBusyRef.current = false;
      if (mountedRef.current) setRepairBusy(null);
    }
  }, [mountedRef, report, t]);

  const containerClass =
    variant === "card"
      ? "space-y-3 rounded-panel border border-border bg-surface p-5"
      : hideHeader
        ? "space-y-3 px-3 pb-2 pt-1"
        : "space-y-3 px-5 py-4";

  const panelLabel = t("luchikey.networkSelfCheck.title", {
    defaultValue: "网络与代理自检",
  });
  const liveStatusText = running
    ? t("luchikey.networkSelfCheck.running", { defaultValue: "正在自检…" })
    : error
      ? t("luchikey.networkSelfCheck.failed", {
          error,
          defaultValue: "网络自检失败：{{error}}",
        })
      : report
        ? buildLocalizedSelfCheckSummary(report, t)
        : "";

  return (
    <div
      role={asDialog ? "dialog" : "region"}
      aria-modal={asDialog ? true : undefined}
      aria-label={panelLabel}
      aria-busy={running}
      className={containerClass}
      data-testid="network-self-check-panel"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        ) {
          return;
        }
        if (onClose) {
          event.preventDefault();
          onClose();
        } else if (
          !running &&
          error &&
          !event.currentTarget.closest('[role="dialog"]')
        ) {
          event.preventDefault();
          setError(null);
        }
      }}
    >
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {liveStatusText}
      </span>
      <div
        className={
          hideHeader
            ? "flex flex-wrap items-center justify-end gap-2"
            : "flex flex-wrap items-center justify-between gap-2"
        }
      >
        {!hideHeader && (
          <div className="min-w-0 flex-1">
            <p className="text-body font-medium text-fg-1">
              {t("luchikey.networkSelfCheck.title", {
                defaultValue: "网络与代理自检",
              })}
            </p>
            <p className="text-caption text-fg-2">
              {t("luchikey.networkSelfCheck.description", {
                defaultValue:
                  "检测 LuchiKey 多域连通性、本地代理端口、系统代理与 WebSocket 状态。",
              })}
            </p>
          </div>
        )}
        <Button
          type="button"
          variant="neutral"
          size="compact"
          disabled={running || repairBusy !== null}
          aria-label={
            running
              ? t("luchikey.networkSelfCheck.running", {
                  defaultValue: "正在自检…",
                })
              : t("luchikey.networkSelfCheck.run", {
                  defaultValue: "一键网络自检",
                })
          }
          data-testid="network-self-check-run"
          onClick={() => void handleRun()}
        >
          {running ? (
            <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" />
          ) : (
            <Activity className="h-3.5 w-3.5" />
          )}
          {running
            ? t("luchikey.networkSelfCheck.running", {
                defaultValue: "正在自检…",
              })
            : t("luchikey.networkSelfCheck.run", {
                defaultValue: "一键网络自检",
              })}
        </Button>
      </div>

      {error && (
        <p
          role="alert"
          className="flex items-start gap-1.5 text-caption text-danger-text"
        >
          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">
            {t("luchikey.networkSelfCheck.failed", {
              error,
              defaultValue: "网络自检失败：{{error}}",
            })}
          </span>
        </p>
      )}

      {report && (
        <div
          aria-live="polite"
          className="space-y-2.5 rounded-lg border border-border bg-subtle p-3.5 text-caption"
          data-testid="network-self-check-result"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              data-testid="network-self-check-summary"
              className="font-medium text-fg-1"
            >
              {buildLocalizedSelfCheckSummary(report, t)}
            </span>
            <span title={report.checkedAt} className="tabular-nums text-fg-3">
              {formatDateTime(report.checkedAt, i18n.language)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {recommendedOrigin && (
              <Button
                type="button"
                variant="neutral"
                size="compact"
                disabled={
                  running || repairBusy !== null || recommendedAlreadyPinned
                }
                data-testid="network-self-check-pin-mirror"
                onClick={() => void handlePinMirror()}
              >
                {repairBusy === "pin" ? (
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" />
                ) : (
                  <Pin className="h-3.5 w-3.5" />
                )}
                {recommendedAlreadyPinned
                  ? t("luchikey.networkSelfCheck.mirrorAlreadyPinned", {
                      defaultValue: "已固定",
                    })
                  : report.fastestOrigin &&
                      report.preferredOrigin &&
                      report.fastestOrigin !== report.preferredOrigin
                    ? t("luchikey.networkSelfCheck.pinFastestMirror", {
                        defaultValue: "固定最快镜像",
                      })
                    : t("luchikey.networkSelfCheck.pinMirror", {
                        defaultValue: "固定推荐镜像",
                      })}
              </Button>
            )}
            {currentPinnedOrigin !== null && (
              <Button
                type="button"
                variant="neutral"
                size="compact"
                disabled={running || repairBusy !== null}
                data-testid="network-self-check-reset-auto-mirror"
                onClick={() => void handleResetMirrorAuto()}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {t("luchikey.login.switchMirrorAuto", {
                  defaultValue: "切回自动选线",
                })}
              </Button>
            )}
            {!report.proxyRunning && !report.loopbackConflict && (
              <Button
                type="button"
                variant="neutral"
                size="compact"
                disabled={running || repairBusy !== null}
                data-testid="network-self-check-start-proxy"
                onClick={() => void handleStartProxy()}
              >
                {repairBusy === "proxy" ? (
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                {t("luchikey.networkSelfCheck.startProxy", {
                  defaultValue: "启动本地代理",
                })}
              </Button>
            )}
            {report.loopbackConflict && (
              <Button
                type="button"
                variant="neutral"
                size="compact"
                disabled={running || repairBusy !== null}
                data-testid="network-self-check-switch-port"
                onClick={() => void handleSwitchFreePort()}
              >
                {repairBusy === "port" ? (
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                {t("luchikey.networkSelfCheck.switchFreePort", {
                  defaultValue: "自动换空闲端口",
                })}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="compact"
              disabled={running || repairBusy !== null}
              data-testid="network-self-check-copy-summary"
              onClick={() => void handleCopySummary()}
            >
              <Copy className="h-3.5 w-3.5" />
              {t("luchikey.networkSelfCheck.copySummary", {
                defaultValue: "复制脱敏诊断摘要",
              })}
            </Button>
          </div>

          {regionalHint && (
            <div
              data-testid="network-self-check-regional-hint"
              className="flex items-start gap-1.5 rounded-md bg-primary/5 px-2.5 py-1.5 text-fg-2"
            >
              <Compass
                aria-hidden="true"
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary"
              />
              <span className="min-w-0 break-words">
                {regionalHint.region
                  ? t("luchikey.networkSelfCheck.regionalHintWithRegion", {
                      region: localizedRegionLabel(regionalHint.region, t),
                      endpoint: regionalHint.preferredEndpoint,
                    })
                  : t("luchikey.networkSelfCheck.regionalHint", {
                      endpoint: regionalHint.preferredEndpoint,
                    })}
              </span>
            </div>
          )}

          <div className="grid gap-1.5 sm:grid-cols-2">
            <div className="flex items-center gap-1.5 text-fg-2">
              {report.proxyRunning ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success-text" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning-text" />
              )}
              <span>
                {t("luchikey.networkSelfCheck.localProxy", {
                  port: report.proxyPort,
                  state: report.proxyRunning
                    ? t("luchikey.networkSelfCheck.runningState", {
                        defaultValue: "运行中",
                      })
                    : t("luchikey.networkSelfCheck.stoppedState", {
                        defaultValue: "未启动",
                      }),
                  defaultValue: "本地代理 (127.0.0.1:{{port}})：{{state}}",
                })}
              </span>
            </div>

            <div className="flex items-center gap-1.5 text-fg-2">
              {report.loopbackConflict ? (
                <XCircle className="h-3.5 w-3.5 shrink-0 text-danger-text" />
              ) : report.loopbackReachable ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success-text" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning-text" />
              )}
              <span className="min-w-0 break-words">
                {report.loopbackConflict
                  ? t("luchikey.networkSelfCheck.loopbackConflict", {
                      reason: report.loopbackConflict,
                      defaultValue: "环回冲突：{{reason}}",
                    })
                  : report.loopbackReachable
                    ? t("luchikey.networkSelfCheck.loopbackOk", {
                        defaultValue: "环回连通：正常",
                      })
                    : t("luchikey.networkSelfCheck.loopbackUnreachable", {
                        defaultValue: "环回连通：未检测到本地代理",
                      })}
              </span>
            </div>

            <div className="flex items-center gap-1.5 text-fg-2">
              <span className="min-w-0 break-words">
                {t("luchikey.networkSelfCheck.systemProxy", {
                  proxy: report.systemProxyDetected
                    ? redactSystemProxy(report.systemProxyDetected)
                    : t("luchikey.networkSelfCheck.none", {
                        defaultValue: "无",
                      }),
                  defaultValue: "系统代理：{{proxy}}",
                })}
              </span>
            </div>

            {report.systemProxyDetected?.startsWith("pac:") && (
              <div className="flex items-start gap-1.5 rounded-md bg-warning-soft px-2 py-1.5 text-fg-2 sm:col-span-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-text" />
                <span className="min-w-0 break-words">
                  {t("luchikey.networkSelfCheck.pacOnlyHint")}
                </span>
              </div>
            )}

            <div className="flex items-center gap-1.5 text-fg-2">
              {report.wsProbeOk === true ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success-text" />
              ) : report.wsProbeOk === false ? (
                <XCircle className="h-3.5 w-3.5 shrink-0 text-danger-text" />
              ) : null}
              <span className="min-w-0 break-words">
                {report.wsProbeOk === true
                  ? t("luchikey.networkSelfCheck.wsOk", {
                      ms: report.wsProbeLatencyMs ?? 0,
                      defaultValue: "WebSocket 握手：正常 ({{ms}}ms)",
                    })
                  : report.wsProbeOk === false
                    ? t("luchikey.networkSelfCheck.wsFailed", {
                        error: report.wsProbeError ?? "",
                        defaultValue: "WebSocket 握手失败：{{error}}",
                      })
                    : t("luchikey.networkSelfCheck.wsSkipped", {
                        defaultValue: "WebSocket 握手：未检测",
                      })}
              </span>
            </div>
          </div>

          {report.origins.length > 0 && (
            <div className="space-y-1 border-t border-border pt-2">
              {report.origins.map((item) => {
                const isPreferred = report.preferredOrigin === item.origin;
                return (
                  <div
                    key={item.origin}
                    className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11.5px]"
                  >
                    <span className="flex min-w-0 items-center gap-1.5 text-fg-1">
                      {item.ok ? (
                        <CheckCircle2 className="h-3 w-3 shrink-0 text-success-text" />
                      ) : (
                        <XCircle className="h-3 w-3 shrink-0 text-danger-text" />
                      )}
                      <span className="truncate">{item.origin}</span>
                      {isPreferred && (
                        <span className="rounded bg-primary/10 px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-primary">
                          {t("luchikey.networkSelfCheck.preferred", {
                            defaultValue: "当前优先",
                          })}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 tabular-nums text-fg-2">
                      {item.ok
                        ? `${item.statusCode ?? "OK"} · ${item.latencyMs ?? 0}ms`
                        : item.error ||
                          (item.statusCode
                            ? `HTTP ${item.statusCode}`
                            : "FAIL")}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
