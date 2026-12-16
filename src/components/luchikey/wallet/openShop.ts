import type { TFunction } from "i18next";
import { settingsApi } from "@/lib/api/settings";
import { shopUrlFor } from "@/lib/luchikey/shopUrl";
import { toast } from "@/lib/toast";
import { markShopVisit } from "./shopReturn";

/** 在系统浏览器里打开会员代充商店，并记录访问时间以便回来后提示粘贴兑换码 */
export function openShop(
  t: TFunction,
  language: string,
  relayHostOrUrl?: string | null,
): void {
  const dark =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark");
  const url = shopUrlFor({ dark, language, relayHostOrUrl });
  void settingsApi.openExternal(url).then(
    () => markShopVisit(Date.now()),
    () => {
      toast.error(t("luchikey.shop.openFailed", { url }));
    },
  );
}
