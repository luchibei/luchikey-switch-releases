import { EDITION, mapEditionUrlForHost } from "@/config/edition";

/** 给会员代充商店 URL 附上当前的主题与语言参数，并按当前激活域映射 `.cn` / `.com` */
export function shopUrlFor({
  dark,
  language,
  hostOrOrigin,
}: {
  dark: boolean;
  language: string;
  hostOrOrigin?: string | null;
}): string {
  const url = new URL(mapEditionUrlForHost(EDITION.shopUrl, hostOrOrigin));
  url.searchParams.set("theme", dark ? "dark" : "light");
  url.searchParams.set(
    "lang",
    language.toLowerCase().startsWith("en") ? "en-US" : "zh-CN",
  );
  return url.toString();
}
