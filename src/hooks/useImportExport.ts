import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import { settingsApi } from "@/lib/api";
import { reportFrontendError } from "@/lib/frontendLogger";

export type ImportStatus =
  | "idle"
  | "importing"
  | "success"
  | "partial-success"
  | "refresh-warning"
  | "error";

export interface UseImportExportOptions {
  onImportSuccess?: () => void | Promise<void>;
}

export interface UseImportExportResult {
  selectedFile: string;
  status: ImportStatus;
  errorMessage: string | null;
  backupId: string | null;
  isImporting: boolean;
  isBusy: boolean;
  selectImportFile: () => Promise<void>;
  clearSelection: () => void;
  importConfig: () => Promise<void>;
  exportConfig: () => Promise<void>;
  resetStatus: () => void;
}

export function useImportExport(
  options: UseImportExportOptions = {},
): UseImportExportResult {
  const { t } = useTranslation();
  const { onImportSuccess } = options;

  const [selectedFile, setSelectedFile] = useState("");
  const [status, setStatus] = useState<ImportStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [backupId, setBackupId] = useState<string | null>(null);
  const [operation, setOperation] = useState<
    "select" | "import" | "export" | null
  >(null);
  const busy = useRef(false);
  const selection = useRef("");

  // A native dialog can outlive a render. Acquire the lock before any await.
  const begin = useCallback((kind: "select" | "import" | "export") => {
    if (busy.current) return false;
    busy.current = true;
    setOperation(kind);
    return true;
  }, []);
  const finish = useCallback(() => {
    busy.current = false;
    setOperation(null);
  }, []);

  const clearSelection = useCallback(() => {
    if (busy.current) return;
    selection.current = "";
    setSelectedFile("");
    setStatus("idle");
    setErrorMessage(null);
    setBackupId(null);
  }, []);

  const selectImportFile = useCallback(async () => {
    if (!begin("select")) return;
    try {
      const filePath = await settingsApi.openFileDialog();
      if (filePath) {
        selection.current = filePath;
        setSelectedFile(filePath);
        setBackupId(null);
        setStatus("idle");
        setErrorMessage(null);
      }
    } catch (error) {
      reportFrontendError(
        "[useImportExport] Failed to open file dialog",
        error,
      );
      toast.error(
        t("settings.selectFileFailed", {
          defaultValue: "选择文件失败",
        }),
      );
    } finally {
      finish();
    }
  }, [begin, finish, t]);

  const importConfig = useCallback(async () => {
    if (busy.current || selectedFile !== selection.current) return;
    if (!selectedFile) {
      toast.error(
        t("settings.selectFileFailed", {
          defaultValue: "请选择有效的 SQL 备份文件",
        }),
      );
      return;
    }

    if (!begin("import")) return;
    setStatus("importing");
    setErrorMessage(null);

    try {
      const result = await settingsApi.importConfigFromFile(selectedFile);
      if (!result.success) {
        setStatus("error");
        const message =
          result.message ||
          t("settings.configCorrupted", {
            defaultValue: "SQL 文件已损坏或格式不正确",
          });
        setErrorMessage(message);
        toast.error(message);
        return;
      }

      // The native import has committed. A failed view refresh must not offer
      // to repeat the import or obscure a separate provider sync warning.
      selection.current = "";
      setSelectedFile("");
      setBackupId(result.backupId ?? null);
      const postSyncWarning = result.warning?.trim();
      let refreshWarning = "";
      try {
        await onImportSuccess?.();
      } catch {
        refreshWarning = t("settings.importRefreshWarning");
      }

      if (postSyncWarning || refreshWarning) {
        const details = [postSyncWarning, refreshWarning]
          .filter(Boolean)
          .join("\n");
        setStatus(postSyncWarning ? "partial-success" : "refresh-warning");
        setErrorMessage(details);
        toast.warning(
          postSyncWarning
            ? t("settings.importPartialSuccess") + "\n" + details
            : details,
          { closeButton: true },
        );
      } else {
        setStatus("success");
        toast.success(
          t("settings.importSuccess", { defaultValue: "配置导入成功" }),
          { closeButton: true },
        );
      }
    } catch (error) {
      reportFrontendError("[useImportExport] Failed to import config", error);
      setStatus("error");
      const message =
        error instanceof Error ? error.message : String(error ?? "");
      setErrorMessage(message);
      toast.error(
        t("settings.importFailedError", {
          defaultValue: "导入配置失败: {{message}}",
          message,
        }),
      );
    } finally {
      finish();
    }
  }, [begin, finish, onImportSuccess, selectedFile, t]);

  const exportConfig = useCallback(async () => {
    if (!begin("export")) return;
    try {
      const now = new Date();
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}`;
      const defaultName = `luchikey-export-${stamp}.sql`;
      const destination = await settingsApi.saveFileDialog(defaultName);
      if (!destination) {
        return;
      }

      const result = await settingsApi.exportConfigToFile(destination);
      if (result.success) {
        const displayPath = result.filePath ?? destination;
        toast.success(
          t("settings.configExported", {
            defaultValue: "配置已导出",
          }) + `\n${displayPath}`,
          { closeButton: true },
        );
      } else {
        toast.error(
          t("settings.exportFailed", {
            defaultValue: "导出配置失败",
          }) + (result.message ? `: ${result.message}` : ""),
        );
      }
    } catch (error) {
      reportFrontendError("[useImportExport] Failed to export config", error);
      toast.error(
        t("settings.exportFailedError", {
          defaultValue: "导出配置失败: {{message}}",
          message: error instanceof Error ? error.message : String(error ?? ""),
        }),
      );
    } finally {
      finish();
    }
  }, [begin, finish, t]);

  const resetStatus = useCallback(() => {
    if (busy.current) return;
    setStatus("idle");
    setErrorMessage(null);
    setBackupId(null);
  }, []);

  return {
    selectedFile,
    status,
    errorMessage,
    backupId,
    isImporting: operation === "import",
    isBusy: operation !== null,
    selectImportFile,
    clearSelection,
    importConfig,
    exportConfig,
    resetStatus,
  };
}
