/** Preferred LuchiKey endpoint followed by the failover origins. */
export const RELAY_ORIGINS: readonly string[] = [
  "https://sub2api.luchi.cc",
  "https://luchikeyai.com",
  "https://app.luchikey.org",
  "https://sub2api.luchikey.cn",
  "https://sub2api.luchikey.com",
];

export function relayCatalogUrl(endpoint: string): string | undefined {
  const base = endpoint.replace(/\/+$/, "");
  return RELAY_ORIGINS.some((origin) => base === `${origin}/v1`)
    ? `${base}/models`
    : undefined;
}
