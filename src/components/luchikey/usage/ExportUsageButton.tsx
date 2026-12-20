import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { FileDown, X } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  USAGE_EXPORT_PAGE_SIZE,
  usageApi,
  type UsageQuery,
} from "@/lib/api/relayUsage";
import { formatCount } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { ExportCancelled, usageCsvName } from "@/lib/luchikey/usageCsv";
import type { DateSpan } from "@/lib/luchikey/usageRange";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { ExportBusyContext } from "./useAccountUsage";
import {
  ExportTooLarge,
  MAX_CSV_BYTES,
  buildUsageExport,
  type ExportProgress,
} from "./usageExportCsv";
import { loadUsageDisplaySettings } from "./useUsageDisplaySettings";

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

/**
 * 导出 CSV：优先调用后端 `relay_export_usage_csv`（单次请求直出服务端流式 CSV）；
 * 仅在老网关返回 404/不支持时回退按页拉取并在客户端拼装 CSV。进行中显示状态并支持取消。
 */
export function ExportUsageButton({
  query,
  span,
}: {
  query: UsageQuery | null;
  span: DateSpan | null;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const reportExportBusy = useContext(ExportBusyContext);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const controller = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 离开用量页：停掉还在取的导出，并重置忙状态
  useEffect(
    () => () => {
      controller.current?.abort();
      reportExportBusy(false);
    },
    [reportExportBusy],
  );

  const run = async () => {
    if (!query || !span || controller.current) return;
    const abort = new AbortController();
    const target = captureProfileTarget(queryClient);
    controller.current = abort;
    reportExportBusy(true);
    setProgress({ page: 0, pages: 0 });
    try {
      let fallbackToClient = false;
      if (typeof usageApi.exportCsv === "function") {
        try {
          const serverResult = await usageApi.exportCsv(query);
          if (
            abort.signal.aborted ||
            !isSameSessionTarget(queryClient, target)
          ) {
            return;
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
          if (
            abort.signal.aborted ||
            !isSameSessionTarget(queryClient, target)
          ) {
            throw new ExportCancelled();
          }
          if (shouldFallbackToClientExport(serverError)) {
            fallbackToClient = true;
          } else {
            throw serverError;
          }
        }
      } else {
        fallbackToClient = true;
      }

      if (!fallbackToClient) return;

      const display = await loadUsageDisplaySettings(queryClient);
      const result = await buildUsageExport(
        (page) => {
          if (!isSameSessionTarget(queryClient, target)) {
            throw new ExportCancelled();
          }
          return usageApi.list(query, page, USAGE_EXPORT_PAGE_SIZE, {
            by: "created_at",
            order: "asc",
          });
        },
        {
          columns: {
            cacheRate: display.showCacheRate,
            upstreamModel: display.showUpstreamResponseModel,
          },
          labels: {
            billingMode: (mode) =>
              t(`luchikey.usage.billingMode.${mode}`, { defaultValue: mode }),
            imageSizeNotRecorded: t(
              "luchikey.usage.export.imageSizeNotRecorded",
            ),
            imageSizeLegacy: t("luchikey.usage.export.imageSizeLegacy"),
          },
          signal: abort.signal,
          onProgress: setProgress,
        },
      );
      if (abort.signal.aborted || !isSameSessionTarget(queryClient, target)) {
        throw new ExportCancelled();
      }
      if (result.rows === 0) {
        toast.info(t("luchikey.usage.export.empty"));
        return;
      }
      const path = await saveCsv(span, result.csv);
      if (path === null || !isSameSessionTarget(queryClient, target)) return;
      const rows = formatCount(result.rows, locale);
      toast.success(t("luchikey.usage.export.saved", { rows, path }));
      if (result.truncated) {
        toast.warning(t("luchikey.usage.export.truncated", { rows }));
      }
    } catch (error) {
      if (!isSameSessionTarget(queryClient, target)) return;
      if (error instanceof ExportCancelled) {
        toast.info(t("luchikey.usage.export.cancelled"));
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
      if (mountedRef.current) setProgress(null);
      reportExportBusy(false);
    }
  };

  const saveCsv = async (range: DateSpan, content: string) => {
    try {
      return await usageApi.saveCsv(usageCsvName(range), content);
    } catch (error) {
      toast.error(
        t("luchikey.usage.export.saveFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return null;
    }
  };

  if (progress) {
    return (
      <div className="flex items-center gap-2">
        <span
          role="status"
          className="lk-num text-[12.5px] font-semibold text-[var(--lk-ink-2)]"
        >
          {progress.pages > 0
            ? t("luchikey.usage.export.progress", {
                page: progress.page,
                pages: progress.pages,
              })
            : t("luchikey.usage.export.starting")}
        </span>
        <PillButton
          size="sm"
          variant="muted"
          icon={X}
          onClick={() => controller.current?.abort()}
        >
          {t("luchikey.usage.export.cancel")}
        </PillButton>
      </div>
    );
  }
  return (
    <PillButton
      size="sm"
      variant="outline"
      icon={FileDown}
      disabled={!query || !span}
      onClick={() => void run()}
    >
      {t("luchikey.usage.export.button")}
    </PillButton>
  );
}
