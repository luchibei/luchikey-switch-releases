import type { TFunction } from "i18next";
import type { UsageLog } from "@/lib/api/relayUsage";

const STANDARD_IMAGE_SIZES = new Set(["1K", "2K", "4K"]);
const BREAKDOWN_ORDER = ["1K", "2K", "4K"] as const;

export function isImageUsage(
  log: Pick<UsageLog, "imageCount" | "billingMode">,
): boolean {
  return (
    log.imageCount > 0 &&
    log.billingMode !== "token" &&
    log.billingMode !== "video"
  );
}

export function billingSizeText(
  t: TFunction,
  log: Pick<UsageLog, "imageSize">,
): string {
  const size = log.imageSize?.trim();
  if (!size) return t("luchikey.usageDetail.image.notRecorded");
  if (STANDARD_IMAGE_SIZES.has(size)) return size;
  if (size === "mixed") return t("luchikey.usageDetail.image.mixed");
  return t("luchikey.usageDetail.image.legacySize", { size });
}

export function sizeSourceText(
  t: TFunction,
  log: Pick<UsageLog, "imageSizeSource" | "imageSize">,
): string {
  const src = log.imageSizeSource?.trim();
  switch (src) {
    case "output":
      return t("luchikey.usageDetail.image.sources.output");
    case "input":
      return t("luchikey.usageDetail.image.sources.input");
    case "default":
      return t("luchikey.usageDetail.image.sources.default");
    case "legacy":
      return t("luchikey.usageDetail.image.sources.legacy");
    case "content_rejected":
      return t("luchikey.usageDetail.image.sources.content_rejected");
    default:
      return log.imageSize?.trim()
        ? t("luchikey.usageDetail.image.sources.legacy")
        : t("luchikey.usageDetail.image.sources.missing");
  }
}

export function inputSizeText(
  t: TFunction,
  log: Pick<UsageLog, "imageInputSize">,
): string {
  return (
    log.imageInputSize?.trim() || t("luchikey.usageDetail.image.unknownSize")
  );
}

export function outputSizeText(
  t: TFunction,
  log: Pick<UsageLog, "imageOutputSize">,
): string {
  return (
    log.imageOutputSize?.trim() || t("luchikey.usageDetail.image.unknownSize")
  );
}

export function breakdownText(
  log: Pick<UsageLog, "imageSizeBreakdown">,
): string | null {
  const bd = log.imageSizeBreakdown;
  if (!bd) return null;
  const parts: string[] = [];
  for (const key of BREAKDOWN_ORDER) {
    const count = bd[key];
    if (typeof count === "number" && Number.isFinite(count) && count > 0) {
      parts.push(`${key} × ${count}`);
    }
  }
  return parts.length > 0 ? parts.join(", ") : null;
}

export function unitPrice(
  log: Pick<UsageLog, "totalCost" | "imageCount">,
): number {
  if (log.imageCount <= 0 || !Number.isFinite(log.totalCost)) return 0;
  const value = log.totalCost / log.imageCount;
  return Number.isFinite(value) ? value : 0;
}

export function contentRejected(
  log: Pick<UsageLog, "imageSizeSource">,
): boolean {
  return log.imageSizeSource?.trim() === "content_rejected";
}
