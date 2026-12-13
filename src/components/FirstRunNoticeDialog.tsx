import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { Sparkles } from "lucide-react";
import { deferPopupsThisSession } from "@/components/luchikey/notices/noticeSession";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { LUCHIKEY_SHELL_ENABLED } from "@/config/edition";
import { useSettingsQuery } from "@/lib/query";
import { settingsApi } from "@/lib/api";
import { markSeen } from "@/lib/version";

/** 首次运行欢迎提示：仅当后端启动阶段保留 firstRunNoticeConfirmed 为空时弹出。 */
export function FirstRunNoticeDialog() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data: settings } = useSettingsQuery();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dismissedForSession, setDismissedForSession] = useState(false);
  const savingRef = useRef(false);

  // 后端启动时已经决定好要不要弹：条件不满足的话字段会立即被写成 true，
  // 所以前端这里只需要判空即可——与其他既有确认标记的模式一致。
  const isOpen =
    settings != null &&
    settings.firstRunNoticeConfirmed !== true &&
    !dismissedForSession;

  useEffect(() => {
    if (isOpen) {
      deferPopupsThisSession();
    }
  }, [isOpen]);

  const handleAcknowledge = async () => {
    if (!settings || savingRef.current || saving) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const { webdavSync: _, ...rest } = settings;
      // 新装用户看的就是新界面、新版本，「界面改版了」弹窗和更新摘要一并记成已看过；
      // LuchiKey 版同时记下待自动开启 Codex 本地路由（并把老用户一次性邀请记成已处理，
      // 等新装用户配好/激活 LuchiKey Codex 中转站时自动进入本地路由，绝不闪现升级邀请弹窗）。
      const version = await getVersion().catch(() => undefined);
      await settingsApi.save({
        ...rest,
        firstRunNoticeConfirmed: true,
        newLayoutNoticeConfirmed: true,
        whatsNewSeenVersion: markSeen(settings.whatsNewSeenVersion, version),
        ...(LUCHIKEY_SHELL_ENABLED
          ? {
              codexAutoLocalRoutingPending: true,
              localRoutingNoticeConfirmed: true,
            }
          : {}),
      });
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
    } catch (error) {
      console.error("Failed to save firstRunNoticeConfirmed:", error);
      setSaveError(
        error instanceof Error ? error.message : String(error ?? "Save failed"),
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !savingRef.current && !saving) {
          if (saveError) {
            setDismissedForSession(true);
          } else {
            void handleAcknowledge();
          }
        }
      }}
    >
      <DialogContent className="max-w-md" zIndex="top">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-fg-1" />
            {t("firstRunNotice.title")}
          </DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-auto space-y-3 overflow-y-auto px-6 py-5">
          <DialogDescription className="whitespace-pre-line leading-relaxed">
            {t("firstRunNotice.bodyDefault")}
          </DialogDescription>
          <DialogDescription className="whitespace-pre-line leading-relaxed">
            {t("firstRunNotice.bodyOfficial")}
          </DialogDescription>
          {saveError && (
            <p
              role="alert"
              className="rounded-lg border border-danger-text/30 bg-danger-soft px-3 py-2 text-xs text-danger-text"
            >
              {saveError}
            </p>
          )}
        </div>
        <DialogFooter>
          {saveError && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setDismissedForSession(true)}
              disabled={saving}
            >
              {t("firstRunNotice.dismissForSession")}
            </Button>
          )}
          <Button onClick={() => void handleAcknowledge()} disabled={saving}>
            {t("firstRunNotice.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
