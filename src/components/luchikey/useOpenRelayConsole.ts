import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import type { RelayConsolePage } from "@/config/edition";
import { openRelayConsole, openRelayConsolePath } from "@/lib/luchikey/console";
import { useOptionalRelayAccount } from "./account/RelayAccountProvider";

/**
 * LuchiKey 版：在应用的控制台窗口里打开中转站控制台的某一页（不给页面时打开首页）。窗口打不开
 * 时已经改用浏览器打开，或者两边都打不开，用提示说明。
 */
export function useOpenRelayConsole(): (
  page?: RelayConsolePage,
) => Promise<void> {
  const { t } = useTranslation();
  const relay = useOptionalRelayAccount();
  const origin = relay?.status?.effectiveOrigin ?? relay?.status?.host;
  return useCallback(
    async (page?: RelayConsolePage) => {
      const result = await openRelayConsole(
        page,
        t("luchikey.account.windowTitle"),
        origin,
      );
      if (result === "browser") {
        toast.info(t("luchikey.account.openedInBrowser"));
      } else if (result === "failed") {
        toast.error(t("luchikey.account.openFailed"));
      }
    },
    [origin, t],
  );
}

/** 在控制台窗口里打开指定站内路径（支持带 query 参数） */
export function useOpenRelayConsolePath(): (path: string) => Promise<void> {
  const { t } = useTranslation();
  const relay = useOptionalRelayAccount();
  const origin = relay?.status?.effectiveOrigin ?? relay?.status?.host;
  return useCallback(
    async (path: string) => {
      const result = await openRelayConsolePath(
        path,
        t("luchikey.account.windowTitle"),
        origin,
      );
      if (result === "browser") {
        toast.info(t("luchikey.account.openedInBrowser"));
      } else if (result === "failed") {
        toast.error(t("luchikey.account.openFailed"));
      }
    },
    [origin, t],
  );
}
