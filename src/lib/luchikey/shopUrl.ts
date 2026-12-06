import { EDITION } from "@/config/edition";

/** 给会员代充商店 URL 附上当前的主题与语言参数 */
export function shopUrlFor({
  dark,
  language,
}: {
  dark: boolean;
  language: string;
}): string {
  const url = new URL(EDITION.shopUrl);
  url.searchParams.set("theme", dark ? "dark" : "light");
  url.searchParams.set(
    "lang",
    language.toLowerCase().startsWith("en") ? "en-US" : "zh-CN",
  );
  return url.toString();
}
