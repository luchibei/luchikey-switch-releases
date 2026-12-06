import type { TFunction } from "i18next";
import type { KeysConcurrencySnapshot } from "@/lib/api/relayKeyConcurrency";

export type KeyQueuePolicy = KeysConcurrencySnapshot["queuePolicy"];

export interface IpRuleSummary {
  shown: string[];
  extra: number;
}

export function summarizeIpRules(
  list: readonly string[] | undefined,
  max = 3,
): IpRuleSummary {
  const entries = (list ?? []).filter((item) => item.trim() !== "");
  return {
    shown: entries.slice(0, max),
    extra: Math.max(0, entries.length - max),
  };
}

export function ipShieldLabel(
  t: TFunction,
  allowCount: number,
  denyCount: number,
): string | null {
  if (allowCount === 0 && denyCount === 0) return null;
  if (allowCount > 0 && denyCount > 0) {
    return t("luchikey.keyTools.details.shieldBoth", {
      allow: allowCount,
      deny: denyCount,
    });
  }
  if (allowCount > 0) {
    return t("luchikey.keyTools.details.shieldAllow", { allow: allowCount });
  }
  return t("luchikey.keyTools.details.shieldDeny", { deny: denyCount });
}

export function queuePolicyText(
  t: TFunction,
  concurrencyLimit: number,
  policy: KeyQueuePolicy | undefined,
  opts: { loading?: boolean; error?: boolean } = {},
): string {
  if (concurrencyLimit <= 0) {
    return t("luchikey.keyTools.queue.unlimited");
  }
  if (opts.loading && !policy) {
    return t("luchikey.keyTools.queue.loading");
  }
  if (opts.error || !policy) {
    return t("luchikey.keyTools.queue.unavailable");
  }
  if (policy.maxWaiting <= 0) {
    return t("luchikey.keyTools.queue.disabled");
  }
  return t("luchikey.keyTools.queue.enabled", {
    max: policy.maxWaiting,
    seconds: policy.timeoutSeconds,
  });
}
