import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  X,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/hover-tip";
import { Checkbox } from "@/components/ui/checkbox";
import type { EnvConflict } from "@/types/env";
import { deleteEnvVars } from "@/lib/api/env";
import { toast } from "@/lib/toast";
import { reportFrontendError } from "@/lib/frontendLogger";
import { maskValue } from "@/utils/deeplinkRisk";
import { extractErrorMessage } from "@/utils/errorUtils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface EnvWarningBannerProps {
  conflicts: EnvConflict[];
  onDismiss: () => void;
  onDeleted: () => void;
}

export function EnvWarningBanner({
  conflicts,
  onDismiss,
  onDeleted,
}: EnvWarningBannerProps) {
  const { t } = useTranslation();
  const baseId = useId();
  const selectAllId = `${baseId}-select-all`;
  const [isExpanded, setIsExpanded] = useState(false);
  const [selectedConflicts, setSelectedConflicts] = useState<Set<string>>(
    new Set(),
  );
  const [isDeleting, setIsDeleting] = useState(false);
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(new Set());

  const validKeys = useMemo(
    () => new Set(conflicts.map((c) => `${c.varName}:${c.sourcePath}`)),
    [conflicts],
  );

  useEffect(() => {
    setSelectedConflicts((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set<string>();
      for (const key of prev) {
        if (validKeys.has(key)) next.add(key);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [validKeys]);

  const activeSelectedKeys = useMemo(() => {
    const next = new Set<string>();
    for (const key of selectedConflicts) {
      if (validKeys.has(key)) next.add(key);
    }
    return next;
  }, [selectedConflicts, validKeys]);

  const toggleReveal = (key: string) => {
    setRevealedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  if (conflicts.length === 0) {
    return null;
  }

  const toggleSelection = (key: string) => {
    const newSelection = new Set(activeSelectedKeys);
    if (newSelection.has(key)) {
      newSelection.delete(key);
    } else {
      newSelection.add(key);
    }
    setSelectedConflicts(newSelection);
  };

  const toggleSelectAll = () => {
    if (activeSelectedKeys.size === conflicts.length) {
      setSelectedConflicts(new Set());
    } else {
      setSelectedConflicts(new Set(validKeys));
    }
  };

  const handleDelete = async () => {
    setShowConfirmDialog(false);
    setIsDeleting(true);

    try {
      const conflictsToDelete = conflicts.filter((c) =>
        activeSelectedKeys.has(`${c.varName}:${c.sourcePath}`),
      );

      if (conflictsToDelete.length === 0) {
        toast.warning(t("env.error.noSelection"));
        return;
      }

      const backupInfo = await deleteEnvVars(conflictsToDelete);

      toast.success(t("env.delete.success"), {
        description: t("env.backup.location", {
          path: backupInfo.backupPath,
        }),
        duration: 5000,
        closeButton: true,
      });

      // 清空选择并通知父组件
      setSelectedConflicts(new Set());
      onDeleted();
    } catch (error) {
      reportFrontendError("Failed to delete env vars", error);
      toast.error(t("env.delete.error"), {
        description: extractErrorMessage(error),
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const getSourceDescription = (conflict: EnvConflict): string => {
    if (conflict.sourceType === "system") {
      if (conflict.sourcePath.includes("HKEY_CURRENT_USER")) {
        return t("env.source.userRegistry");
      } else if (conflict.sourcePath.includes("HKEY_LOCAL_MACHINE")) {
        return t("env.source.systemRegistry");
      } else {
        return t("env.source.systemEnv");
      }
    } else {
      return conflict.sourcePath;
    }
  };

  return (
    <>
      <div className="shrink-0 bg-warning-soft border-b border-transparent">
        <div className="px-6 py-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-warning-text flex-shrink-0 mt-0.5" />

            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-warning-text">
                    {t("env.warning.title")}
                  </h3>
                  <p className="text-sm text-warning-text mt-0.5">
                    {t("env.warning.description", { count: conflicts.length })}
                  </p>
                </div>

                <div className="flex items-center gap-2 flex-shrink-0">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setIsExpanded(!isExpanded)}
                    className="text-warning-text hover:bg-warning-soft"
                  >
                    {isExpanded ? (
                      <>
                        {t("env.actions.collapse")}
                        <ChevronUp className="h-4 w-4 ml-1" />
                      </>
                    ) : (
                      <>
                        {t("env.actions.expand")}
                        <ChevronDown className="h-4 w-4 ml-1" />
                      </>
                    )}
                  </Button>

                  <HoverTip content={t("common.close")}>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t("common.close")}
                      onClick={onDismiss}
                      className="text-warning-text hover:bg-warning-soft"
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </HoverTip>
                </div>
              </div>

              {isExpanded && (
                <div className="mt-4 space-y-3">
                  <div className="flex items-center gap-2 pb-2 border-b border-transparent">
                    <Checkbox
                      id={selectAllId}
                      checked={activeSelectedKeys.size === conflicts.length}
                      onCheckedChange={toggleSelectAll}
                    />
                    <label
                      htmlFor={selectAllId}
                      className="text-sm font-medium text-warning-text cursor-pointer"
                    >
                      {t("env.actions.selectAll")}
                    </label>
                  </div>

                  <div className="max-h-96 overflow-y-auto space-y-2">
                    {conflicts.map((conflict, index) => {
                      const key = `${conflict.varName}:${conflict.sourcePath}`;
                      const itemId = `${baseId}-conflict-${index}`;
                      const isRevealed = revealedKeys.has(key);
                      const maskedValue = maskValue(
                        conflict.varName,
                        conflict.varValue,
                      );
                      const canReveal = maskedValue !== conflict.varValue;
                      const displayedValue = isRevealed
                        ? conflict.varValue
                        : maskedValue;
                      return (
                        <div
                          key={key}
                          className="flex items-start gap-3 p-3 bg-surface rounded-md border border-transparent"
                        >
                          <Checkbox
                            id={itemId}
                            checked={activeSelectedKeys.has(key)}
                            onCheckedChange={() => toggleSelection(key)}
                          />

                          <div className="flex-1 min-w-0">
                            <label
                              htmlFor={itemId}
                              className="block text-sm font-medium text-fg-1 cursor-pointer"
                            >
                              {conflict.varName}
                            </label>
                            <div className="mt-1 flex items-center gap-1.5 text-xs text-fg-2">
                              <span className="break-all">
                                {t("env.field.value")}: {displayedValue}
                              </span>
                              {canReveal && (
                                <button
                                  type="button"
                                  onClick={() => toggleReveal(key)}
                                  aria-label={
                                    isRevealed
                                      ? t("common.hide")
                                      : t("common.show")
                                  }
                                  title={
                                    isRevealed
                                      ? t("common.hide")
                                      : t("common.show")
                                  }
                                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg-2 hover:bg-subtle hover:text-fg-1"
                                >
                                  {isRevealed ? (
                                    <EyeOff className="h-3.5 w-3.5" />
                                  ) : (
                                    <Eye className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              )}
                            </div>
                            <p className="text-xs text-fg-2 mt-1">
                              {t("env.field.source")}:{" "}
                              {getSourceDescription(conflict)}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-transparent">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSelectedConflicts(new Set())}
                      disabled={activeSelectedKeys.size === 0}
                      className="text-warning-text border-transparent"
                    >
                      {t("env.actions.clearSelection")}
                    </Button>

                    <Button
                      variant="neutral"
                      size="sm"
                      onClick={() => setShowConfirmDialog(true)}
                      disabled={activeSelectedKeys.size === 0 || isDeleting}
                      className="gap-1"
                    >
                      <Trash2 className="h-4 w-4" />
                      {isDeleting
                        ? t("env.actions.deleting")
                        : t("env.actions.deleteSelected", {
                            count: activeSelectedKeys.size,
                          })}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <Dialog open={showConfirmDialog} onOpenChange={setShowConfirmDialog}>
        <DialogContent className="max-w-md" zIndex="top">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-danger-text" />
              {t("env.confirm.title")}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                <p>
                  {t("env.confirm.message", { count: activeSelectedKeys.size })}
                </p>
                <p className="text-sm text-fg-2">
                  {t("env.confirm.backupNotice")}
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowConfirmDialog(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button variant="solid" onClick={handleDelete}>
              {t("env.confirm.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
