import type { TFunction } from "i18next";
import { openShopSso } from "@/lib/api/relayAccount";
import { settingsApi } from "@/lib/api/settings";
import { shopUrlFor } from "@/lib/luchikey/shopUrl";
import { toast } from "@/lib/toast";
import { markShopVisit } from "./shopReturn";

function shopLangFor(language: string): string {
  return language.trim().toLowerCase().startsWith("en") ? "en-US" : "zh-CN";
}

/**
 * 在系统浏览器里一键免密打开官方代充商店，并记录访问时间以便回来后提示粘贴兑换码。
 * SSO 失败（如未登录或旧网关不支持）时优雅回退为普通商店链接。
 */
export function openShop(
  t: TFunction,
  language: string,
  relayHostOrUrl?: string | null,
): void {
  const dark =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark");
  const theme = dark ? "dark" : "light";
  const lang = shopLangFor(language);
  const fallbackUrl = shopUrlFor({ dark, language, relayHostOrUrl });

  void openShopSso(theme, lang).then(
    (result) => {
      markShopVisit(Date.now());
      if (result && typeof result === "object" && result.outcome === "plain") {
        toast.info(
          t("luchikey.shop.openedWithoutSso", {
            defaultValue: "已打开商店，未能自动登录，请在浏览器中手动登录。",
          }),
        );
      }
    },
    () =>
      settingsApi.openExternal(fallbackUrl).then(
        () => markShopVisit(Date.now()),
        () => {
          toast.error(t("luchikey.shop.openFailed", { url: fallbackUrl }));
        },
      ),
  );
}
