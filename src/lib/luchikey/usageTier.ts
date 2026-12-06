import type { TFunction } from "i18next";
import type { UsageLog } from "@/lib/api/relayUsage";

const KNOWN_BILLED_TIERS = new Set([
  "standard",
  "auto",
  "scale",
  "priority",
  "ultrafast",
  "flex",
]);

/** 规范化服务档位：fast -> priority，default/standard -> standard，其余小写 */
export function normalizeServiceTier(
  tier: string | null | undefined,
): string | null {
  const trimmed = tier?.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === "fast") return "priority";
  if (trimmed === "default" || trimmed === "standard") return "standard";
  return trimmed;
}

/** 实际计费档位：billingTier 在已知档位内优先用它，否则回退 serviceTier */
export function billedServiceTier(
  log: Pick<UsageLog, "serviceTier" | "billingTier">,
): string | null {
  const billed = normalizeServiceTier(log.billingTier);
  if (billed && KNOWN_BILLED_TIERS.has(billed)) return billed;
  return normalizeServiceTier(log.serviceTier);
}

/** 若请求档位与计费档位不同，返回规范化后的请求档位；否则 null */
export function requestedTierIfChanged(
  log: Pick<UsageLog, "serviceTier" | "billingTier">,
): string | null {
  const requested = normalizeServiceTier(log.serviceTier);
  const billed = billedServiceTier(log);
  if (!requested || !billed || requested === billed) return null;
  return requested;
}

/** 档位易读名 */
export function tierLabel(
  t: TFunction,
  tier: string | null | undefined,
): string {
  const norm = normalizeServiceTier(tier);
  if (norm === "priority") return t("luchikey.usageDetail.tier.priority");
  if (norm === "ultrafast") return t("luchikey.usageDetail.tier.ultrafast");
  if (norm === "flex") return t("luchikey.usageDetail.tier.flex");
  if (norm === "standard" || norm === null) {
    return t("luchikey.usageDetail.tier.standard");
  }
  return tier?.trim() || t("luchikey.usageDetail.tier.standard");
}

/** 推理强度易读名（none/minimal/空 -> null 不显示） */
export function formatReasoningEffort(
  raw: string | null | undefined,
): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const key = trimmed.toLowerCase().replace(/[-_\s]+/g, "");
  switch (key) {
    case "low":
      return "Low";
    case "medium":
      return "Medium";
    case "high":
      return "High";
    case "xhigh":
    case "extrahigh":
      return "XHigh";
    case "max":
      return "Max";
    case "none":
    case "minimal":
      return null;
    default:
      return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  }
}
