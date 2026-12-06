import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { FileDown, X } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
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

/**
 * 导出 CSV：按当前的时间段和筛选一页一页取（每页 1000 条，从旧到新、不并发），边取边转成
 * CSV 行（列与网页控制台一致，见 usageExportCsv），再弹保存对话框；文件里从新到旧排。进行中显示第几页、可以取消；离开用量页也会停（切到「错误请求」不停）。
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
