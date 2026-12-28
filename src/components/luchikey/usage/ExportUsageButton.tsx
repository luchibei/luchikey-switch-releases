import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { FileDown, X } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  USAGE_EXPORT_PAGE_SIZE,
  usageApi,
  type ErrorQuery,
  type UsageQuery,
} from "@/lib/api/relayUsage";
import { formatCount } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { ExportCancelled, usageCsvName } from "@/lib/luchikey/usageCsv";
import type { DateSpan } from "@/lib/luchikey/usageRange";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { ExportBusyContext } from "./useAccountUsage";
import {
  ExportTooLarge,
  MAX_CSV_BYTES,
  buildErrorRequestsExport,
  buildUsageExport,
  type ExportProgress,
} from "./usageExportCsv";
import { loadUsageDisplaySettings } from "./useUsageDisplaySettings";

function errorsCsvName(span: DateSpan): string {
  const base = usageCsvName(span);
  return base.startsWith("usage_")
    ? base.replace(/^usage_/, "error_requests_")
    : `error_requests_${base}`;
}

const MAX_CSV_MB = MAX_CSV_BYTES / (1024 * 1024);

/** 仅当老网关/旧后端返回 404 / 未支持时才回退客户端分页导出，避免把 429/鉴权/网络错误掩盖 */
function shouldFallbackToClientExport(error: unknown): boolean {
  if (isRelayError(error)) {
    return (
      error.kind === "notFound" ||
      error.status === 404 ||
      error.status === 405 ||
      error.status === 501
    );
  }
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  return /unknown command|command .* not found|404|not implemented|unsupported/i.test(
    message,
  );
}

type ExportState =
  | { mode: "server" | "saving" }
  | { mode: "client"; progress: ExportProgress };

/**
 * 导出 CSV：优先调用后端 `relay_export_usage_csv`（单次请求直出服务端流式 CSV）；
 * 仅在老网关返回 404/不支持时回退按页拉取并在客户端拼装 CSV。进行中显示状态并支持取消。
 */
export function ExportUsageButton({
  query,
  errorQuery,
  mode = "logs",
  span,
  onBusyChange,
}: {
  query: UsageQuery | null;
  errorQuery?: ErrorQuery | null;
  mode?: "logs" | "errors";
  span: DateSpan | null;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const reportExportBusy = useContext(ExportBusyContext);
  const [exportState, setExportState] = useState<ExportState | null>(null);
  const controller = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const savingRef = useRef(false);
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 离开用量页或切换账号卸载时：停掉还在取的导出，并重置忙状态
  useEffect(
    () => () => {
      controller.current?.abort();
      reportExportBusy(false);
      onBusyChangeRef.current?.(false);
    },
    [reportExportBusy],
  );

  const run = async () => {
    const activeErrorQuery: ErrorQuery | null =
      mode === "errors"
        ? (errorQuery ??
          (query
            ? {
                startDate: query.startDate,
                endDate: query.endDate,
                timezone: query.timezone,
                apiKeyId: query.apiKeyId,
                model: null,
                category: null,
                statusCode: null,
              }
            : null))
        : null;
    if (
      (mode === "errors" ? !activeErrorQuery : !query) ||
      !span ||
      controller.current
    ) {
      return;
    }
    const abort = new AbortController();
    const target = captureProfileTarget(queryClient);
    controller.current = abort;
    reportExportBusy(true);
    onBusyChangeRef.current?.(true);
    if (mode === "errors" && activeErrorQuery) {
      setExportState({ mode: "client", progress: { page: 0, pages: 0 } });
      try {
        const result = await buildErrorRequestsExport(
          (page) => {
            if (!isSameSessionTarget(queryClient, target)) {
              throw new ExportCancelled();
            }
            return usageApi.errors(
              activeErrorQuery,
              page,
              USAGE_EXPORT_PAGE_SIZE,
            );
          },
          {
            signal: abort.signal,
            onProgress: (progress) => {
              if (mountedRef.current) {
                setExportState({ mode: "client", progress });
              }
            },
          },
        );
        if (!isSameSessionTarget(queryClient, target)) return;
        if (abort.signal.aborted) throw new ExportCancelled();
        if (result.rows === 0) {
          toast.info(t("luchikey.usage.export.empty"));
          return;
        }
        const path = await saveCsv(
          span,
          result.csv,
          abort.signal,
          errorsCsvName(span),
        );
        if (!isSameSessionTarget(queryClient, target)) return;
        if (abort.signal.aborted) throw new ExportCancelled();
        if (path === null) return;
        const rows = formatCount(result.rows, locale);
        toast.success(t("luchikey.usage.export.saved", { rows, path }));
        if (result.truncated) {
          toast.warning(t("luchikey.usage.export.truncated", { rows }));
        }
      } catch (error) {
        if (!isSameSessionTarget(queryClient, target)) return;
        if (error instanceof ExportCancelled) {
          if (mountedRef.current) {
            toast.info(t("luchikey.usage.export.cancelled"));
          }
          return;
        }
        if (error instanceof ExportTooLarge) {
          toast.error(
            t("luchikey.usage.export.tooLarge", { maxMb: MAX_CSV_MB }),
          );
          return;
        }
        toast.error(
          t("luchikey.usage.export.failed", {
            error: relayErrorMessage(t, error),
          }),
        );
        reportError(error);
      } finally {
        controller.current = null;
        if (mountedRef.current) setExportState(null);
        reportExportBusy(false);
        onBusyChangeRef.current?.(false);
      }
      return;
    }

    const activeQuery = query as UsageQuery;
    const hasServerExport = typeof usageApi.exportCsv === "function";
    setExportState(
      hasServerExport
        ? { mode: "server" }
        : { mode: "client", progress: { page: 0, pages: 0 } },
    );
    try {
      let fallbackToClient = !hasServerExport;
      if (hasServerExport) {
        try {
          const serverResult = await usageApi.exportCsv(activeQuery);
          if (!isSameSessionTarget(queryClient, target)) {
            return;
          }
          if (abort.signal.aborted) {
            throw new ExportCancelled();
          }
          if (!serverResult?.saved) {
            return;
          }
          toast.success(
            t("luchikey.usage.export.savedServer", {
              path: serverResult.path ?? serverResult.filename,
            }),
          );
          return;
        } catch (serverError) {
          if (!isSameSessionTarget(queryClient, target)) {
            return;
          }
          if (abort.signal.aborted) {
            throw new ExportCancelled();
          }
          if (shouldFallbackToClientExport(serverError)) {
            fallbackToClient = true;
            if (mountedRef.current) {
              setExportState({
                mode: "client",
                progress: { page: 0, pages: 0 },
              });
            }
          } else {
            throw serverError;
          }
        }
      }

      if (!fallbackToClient) return;

      const display = await loadUsageDisplaySettings(queryClient);
      if (!isSameSessionTarget(queryClient, target)) {
        return;
      }
      if (abort.signal.aborted) {
        throw new ExportCancelled();
      }
      const result = await buildUsageExport(
        (page, cursor) => {
          if (!isSameSessionTarget(queryClient, target)) {
            throw new ExportCancelled();
          }
          return usageApi.list(
            activeQuery,
            page,
            USAGE_EXPORT_PAGE_SIZE,
            {
              by: "created_at",
              order: cursor?.exportById ? "desc" : "asc",
            },
            cursor,
          );
        },
        {
          columns: {
            cacheRate: display.showCacheRate,
            upstreamModel: display.showUpstreamResponseModel,
          },
          labels: {
            billingMode: (billing) =>
              t(`luchikey.usage.billingMode.${billing}`, {
                defaultValue: billing,
              }),
            imageSizeNotRecorded: t(
              "luchikey.usage.export.imageSizeNotRecorded",
            ),
            imageSizeLegacy: t("luchikey.usage.export.imageSizeLegacy"),
          },
          useCursor: true,
          pageSize: USAGE_EXPORT_PAGE_SIZE,
          signal: abort.signal,
          onProgress: (progress) => {
            if (mountedRef.current) {
              setExportState({ mode: "client", progress });
            }
          },
        },
      );
      if (!isSameSessionTarget(queryClient, target)) return;
      if (abort.signal.aborted) {
        throw new ExportCancelled();
      }
      if (result.rows === 0) {
        toast.info(t("luchikey.usage.export.empty"));
        return;
      }
      const path = await saveCsv(span, result.csv, abort.signal);
      if (!isSameSessionTarget(queryClient, target)) return;
      if (abort.signal.aborted) {
        throw new ExportCancelled();
      }
      if (path === null) return;
      const rows = formatCount(result.rows, locale);
      toast.success(t("luchikey.usage.export.saved", { rows, path }));
      if (result.truncated) {
        toast.warning(t("luchikey.usage.export.truncated", { rows }));
      }
    } catch (error) {
      if (!isSameSessionTarget(queryClient, target)) return;
      if (error instanceof ExportCancelled) {
        if (mountedRef.current) {
          toast.info(t("luchikey.usage.export.cancelled"));
        }
        return;
      }
      if (error instanceof ExportTooLarge) {
        toast.error(t("luchikey.usage.export.tooLarge", { maxMb: MAX_CSV_MB }));
        return;
      }
      toast.error(
        t("luchikey.usage.export.failed", {
          error: relayErrorMessage(t, error),
        }),
      );
      reportError(error);
    } finally {
      controller.current = null;
      if (mountedRef.current) setExportState(null);
      reportExportBusy(false);
      onBusyChangeRef.current?.(false);
    }
  };

  const saveCsv = async (
    range: DateSpan,
    content: string,
    signal: AbortSignal,
    filename?: string,
  ) => {
    // Native file selection and writing cannot be stopped by an AbortSignal.
    // The ref also covers a click before React commits the disabled button.
    if (signal.aborted || !mountedRef.current) return null;
    savingRef.current = true;
    setExportState({ mode: "saving" });
    try {
      return await usageApi.saveCsv(filename ?? usageCsvName(range), content);
    } catch (error) {
      if (signal.aborted || !mountedRef.current) return null;
      toast.error(
        t("luchikey.usage.export.saveFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return null;
    } finally {
      savingRef.current = false;
    }
  };

  if (exportState) {
    const isClient = exportState.mode === "client";
    const saving = exportState.mode === "saving";
    return (
      <div className="flex items-center gap-2">
        <span
          role="status"
          className="lk-num text-[12.5px] font-semibold text-[var(--lk-ink-2)]"
        >
          {saving
            ? t("luchikey.usage.export.saving")
            : isClient && exportState.progress.pages > 0
              ? t("luchikey.usage.export.progress", {
                  page: exportState.progress.page,
                  pages: exportState.progress.pages,
                })
              : t("luchikey.usage.export.starting")}
        </span>
        {isClient ? (
          <PillButton
            size="sm"
            variant="muted"
            icon={X}
            onClick={() => {
              if (!savingRef.current) controller.current?.abort();
            }}
          >
            {t("luchikey.usage.export.cancel")}
          </PillButton>
        ) : (
          <PillButton
            size="sm"
            variant="muted"
            icon={X}
            disabled
            title={
              saving
                ? t("luchikey.usage.export.saving")
                : t("luchikey.usage.export.serverCancelHint")
            }
          >
            {t("luchikey.usage.export.cancel")}
          </PillButton>
        )}
      </div>
    );
  }
  return (
    <PillButton
      size="sm"
      variant="outline"
      icon={FileDown}
      disabled={(!query && !errorQuery) || !span}
      onClick={() => void run()}
    >
      {mode === "errors"
        ? t("luchikey.usageErrors.exportErrorsButton")
        : t("luchikey.usage.export.button")}
    </PillButton>
  );
}
