import {
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  Loader2,
  Save,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import type { ImportStatus } from "@/hooks/useImportExport";

interface ImportExportSectionProps {
  status: ImportStatus;
  selectedFile: string;
  errorMessage: string | null;
  backupId: string | null;
  isImporting: boolean;
  isBusy?: boolean;
  onSelectFile: () => Promise<void>;
  onImport: () => Promise<void>;
  onExport: () => Promise<void>;
  onClear: () => void;
}

export function ImportExportSection({
  status,
  selectedFile,
  errorMessage,
  backupId,
  isImporting,
  isBusy = false,
  onSelectFile,
  onImport,
  onExport,
  onClear,
}: ImportExportSectionProps) {
  const { t } = useTranslation();

  const locked = isImporting || isBusy;

  return (
    <section className="space-y-4">
      <header className="space-y-2">
        <h3 className="text-base font-semibold text-fg-1">
          {t("settings.importExport")}
        </h3>
        <p className="text-sm text-fg-2">{t("settings.importExportHint")}</p>
      </header>

      <div className="space-y-4 rounded-lg border border-border bg-subtle p-6">
        {/* Import and Export Buttons Side by Side */}
        <div className="grid grid-cols-2 gap-4 items-stretch">
          {/* Import Button */}
          <div className="relative">
            <Button
              type="button"
              variant="solid"
              className={`w-full h-auto py-3 px-4 ${selectedFile && !isImporting ? "flex-col items-start" : "items-center"}`}
              onClick={!selectedFile ? onSelectFile : onImport}
              disabled={locked}
            >
              <div className="flex items-center gap-2 w-full justify-center">
                {isImporting ? (
                  <Loader2 className="h-4 w-4 motion-safe:animate-spin flex-shrink-0" />
                ) : selectedFile ? (
                  <CheckCircle2 className="h-4 w-4 flex-shrink-0" />
                ) : (
                  <FolderOpen className="h-4 w-4 flex-shrink-0" />
                )}
                <span className="font-medium">
                  {isImporting
                    ? t("settings.importing")
                    : selectedFile
                      ? t("settings.import")
                      : t("settings.selectConfigFile")}
                </span>
              </div>
              {selectedFile && !isImporting && (
                <div className="mt-2 w-full text-left">
                  <p
                    dir="auto"
                    className="text-xs font-mono opacity-80 whitespace-normal break-all"
                  >
                    {selectedFile}
                  </p>
                </div>
              )}
            </Button>
            {selectedFile && (
              <button
                type="button"
                onClick={onClear}
                disabled={locked}
                className="absolute -top-2 -right-2 h-6 w-6 rounded-full bg-danger hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed text-white flex items-center justify-center shadow-lg transition-colors z-10"
                aria-label={t("common.clear")}
              >
                <XCircle className="h-4 w-4" />
              </button>
            )}
          </div>

          {/* Export Button */}
          <div>
            <Button
              type="button"
              variant="neutral"
              className="w-full h-full py-3 px-4 items-center"
              onClick={onExport}
              disabled={locked}
            >
              <Save className="h-4 w-4" />
              {t("settings.exportConfig")}
            </Button>
          </div>
        </div>

        <div role="status" aria-live="polite">
          <ImportStatusMessage
            status={status}
            errorMessage={errorMessage}
            backupId={backupId}
          />
        </div>
      </div>
    </section>
  );
}

interface ImportStatusMessageProps {
  status: ImportStatus;
  errorMessage: string | null;
  backupId: string | null;
}

function ImportStatusMessage({
  status,
  errorMessage,
  backupId,
}: ImportStatusMessageProps) {
  const { t } = useTranslation();

  if (status === "idle") {
    return null;
  }

  const baseClass =
    "flex items-start gap-3 rounded-xl border p-4 text-sm leading-relaxed backdrop-blur-sm";

  if (status === "importing") {
    return (
      <div className={`${baseClass} border-border-strong bg-subtle text-fg-1 `}>
        <Loader2 className="mt-0.5 h-5 w-5 flex-shrink-0 motion-safe:animate-spin" />
        <div>
          <p className="font-semibold">{t("settings.importing")}</p>
          <p className="text-fg-1">{t("common.loading")}</p>
        </div>
      </div>
    );
  }

  if (status === "success") {
    return (
      <div
        className={`${baseClass} border-transparent bg-success-soft text-success-text `}
      >
        <CheckCircle2 className="mt-0.5 h-5 w-5 flex-shrink-0" />
        <div className="space-y-1.5">
          <p className="font-semibold">{t("settings.importSuccess")}</p>
          {backupId ? (
            <p className="text-xs text-success-text">
              {t("settings.backupId")}: {backupId}
            </p>
          ) : null}
          <p className="text-success-text">{t("settings.autoReload")}</p>
        </div>
      </div>
    );
  }

  if (status === "partial-success" || status === "refresh-warning") {
    return (
      <div
        className={`${baseClass} border-transparent bg-warning-soft text-warning-text `}
      >
        <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0" />
        <div className="space-y-1.5">
          <p className="font-semibold">
            {t(
              status === "refresh-warning"
                ? "settings.importSuccess"
                : "settings.importPartialSuccess",
            )}
          </p>
          {backupId ? (
            <p className="text-xs text-warning-text">
              {t("settings.backupId")}: {backupId}
            </p>
          ) : null}
          {errorMessage ? (
            <p className="text-xs text-warning-text whitespace-pre-line">
              {errorMessage}
            </p>
          ) : null}
          {status === "partial-success" && (
            <p className="text-warning-text">
              {t("settings.importPartialHint")}
            </p>
          )}
        </div>
      </div>
    );
  }

  const message = errorMessage || t("settings.importFailed");

  return (
    <div
      className={`${baseClass} border-transparent bg-danger-soft text-danger-text `}
    >
      <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0" />
      <div className="space-y-1.5">
        <p className="font-semibold">{t("settings.importFailed")}</p>
        <p className="text-danger-text">{message}</p>
      </div>
    </div>
  );
}
