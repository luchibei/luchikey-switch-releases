import { EDITION, RELAY_ORIGINS } from "@/config/editionCore";

const RELAY_ORIGIN_SET: ReadonlySet<string> = new Set(RELAY_ORIGINS);

function originOf(url: unknown): string | null {
  if (typeof url !== "string" || !url.trim()) return null;
  try {
    return new URL(url.trim()).origin;
  } catch {
    return null;
  }
}

let preferredRelayOrigin: string | null = null;

export function getRawPreferredRelayOrigin(): string | null {
  return preferredRelayOrigin;
}

export function getPreferredRelayOrigin(): string {
  return preferredRelayOrigin ?? EDITION.relayBaseUrl;
}

/** 同步账号/标题条选中的有效镜像域，确保未显式传参的辅助动作也走最新镜像 */
export function setPreferredRelayOrigin(
  origin: string | null | undefined,
): void {
  const normalized = originOf(origin);
  preferredRelayOrigin =
    normalized && RELAY_ORIGIN_SET.has(normalized) ? normalized : null;
}

export function resetPreferredRelayOriginForTests(): void {
  preferredRelayOrigin = null;
}
