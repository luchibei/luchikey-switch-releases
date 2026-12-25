import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { QueryClientContext } from "@tanstack/react-query";
import { DEFAULT_LANGUAGE, isLanguage, type Language } from "@/i18n/languages";
import { providersApi, settingsApi } from "@/lib/api";
import { reportFrontendError } from "@/lib/frontendLogger";
import { extractErrorMessage } from "@/utils/errorUtils";
import { toast } from "@/lib/toast";

/**
 * 标题条快速切换界面语言：读设置并保留 webdavSync/s3Sync，保存后同步 i18n、localStorage 与托盘菜单。
 * 使用 useContext(QueryClientContext) 以兼容无 QueryClientProvider 的测试/局部渲染。
 */
export function useQuickLanguage() {
  const { t, i18n } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const [changing, setChanging] = useState(false);

  const language: Language = isLanguage(i18n.language)
    ? i18n.language
    : DEFAULT_LANGUAGE;

  const change = async (next: Language) => {
    if (next === language || changing) return;
    setChanging(true);
    try {
      const current = await settingsApi.get();
      const { webdavSync: _webdav, s3Sync: _s3, ...rest } = current;
      await settingsApi.save({ ...rest, language: next });
      const { syncLanguageFromSettings } = await import("@/i18n");
      await syncLanguageFromSettings(next);
      void queryClient?.invalidateQueries({ queryKey: ["settings"] });
      try {
        await providersApi.updateTrayMenu();
      } catch (trayErr) {
        reportFrontendError(
          "[LanguageMenu] Failed to update tray menu",
          trayErr,
        );
      }
    } catch (error) {
      toast.error(
        t("luchikey.nav.languageFailed", {
          error: extractErrorMessage(error),
        }),
      );
    } finally {
      setChanging(false);
    }
  };

  return { language, changing, change };
}
