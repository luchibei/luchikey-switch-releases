import { EDITION, mapEditionUrlForHost } from "@/config/edition";
import { resolveLuchiKeyDomain } from "@/config/editionCore";

export type ShopSourceFamily = "ai" | "org" | "cc" | "cn" | "com";

/** 根据当前网关域推导商店 `?src=` 来源标识，避免共用 `home.luchikey.org` 时回跳漂移 */
export function shopSourceFamilyForHost(
  relayHostOrUrl?: string | null,
): ShopSourceFamily {
  switch (resolveLuchiKeyDomain(relayHostOrUrl)) {
    case "luchikeyai.com":
      return "ai";
    case "luchikey.org":
      return "org";
    case "luchikey.cn":
      return "cn";
    case "luchikey.com":
      return "com";
    default:
      return "cc";
  }
}

/** 给会员代充商店 URL 附上来源域、当前主题与语言参数（支持可选子路径，如 `guest/orders`） */
export function shopUrlFor({
  dark,
  language,
  relayHostOrUrl,
  path,
}: {
  dark: boolean;
  language: string;
  relayHostOrUrl?: string | null;
  path?: string;
}): string {
  const effectiveHost = relayHostOrUrl?.trim() || EDITION.relayBaseUrl;
  const base = mapEditionUrlForHost(EDITION.shopUrl, effectiveHost);
  const url = path
    ? new URL(path.replace(/^\/+/, ""), `${base.replace(/\/+$/, "")}/`)
    : new URL(base);
  url.searchParams.set("src", shopSourceFamilyForHost(effectiveHost));
  url.searchParams.set("theme", dark ? "dark" : "light");
  url.searchParams.set(
    "lang",
    language.toLowerCase().startsWith("en") ? "en-US" : "zh-CN",
  );
  return url.toString();
}
