import { EDITION, mapEditionUrlForHost } from "@/config/edition";

/** 给会员代充商店 URL 附上当前的主题与语言参数 */
export function shopUrlFor({
  dark,
  language,
  relayHostOrUrl,
}: {
  dark: boolean;
  language: string;
  relayHostOrUrl?: string | null;
}): string {
  const url = new URL(mapEditionUrlForHost(EDITION.shopUrl, relayHostOrUrl));
  url.searchParams.set("theme", dark ? "dark" : "light");
  url.searchParams.set(
    "lang",
    language.toLowerCase().startsWith("en") ? "en-US" : "zh-CN",
  );
  return url.toString();
}
