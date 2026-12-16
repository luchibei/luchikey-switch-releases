import type { TFunction } from "i18next";
import type { UsageLog } from "@/lib/api/relayUsage";
import { formatCount } from "@/lib/luchikey/format";
import { formatDuration, formatTokens } from "@/lib/luchikey/usageFormat";
import { billingSizeText, isImageUsage } from "@/lib/luchikey/usageImage";
import { displayDurationMs, displayFirstMs } from "@/lib/luchikey/usageLatency";
import { formatCacheRate } from "./usageExportCsv";
import { formatTps, outputTps } from "./usageRowMetrics";

/** 模型列第二行：站点允许上游回应模型时优先显示，否则显示不同的实际响应模型 */
export function rowSubtitleModel(
  log: Pick<UsageLog, "model" | "responseModel" | "upstreamResponseModel">,
  showUpstreamResponseModel: boolean,
  t: TFunction,
): { text: string; title: string } | null {
  const requested = log.model.trim();
  const upstream = log.upstreamResponseModel?.trim() || null;
  if (showUpstreamResponseModel && upstream && upstream !== requested) {
    return {
      text: t("luchikey.usageDetail.upstreamResponse", { model: upstream }),
      title: upstream,
    };
  }
  const response = log.responseModel?.trim() || null;
  if (response && response !== requested) {
    return {
      text: t("luchikey.usageDetail.responseModelArrow", { model: response }),
      title: t("luchikey.usageDetail.responseModel"),
    };
  }
  return null;
}

/** Tokens / 图片列第一行 */
export function rowTokensLine(
  log: UsageLog,
  t: TFunction,
  locale: string,
): { text: string; title: string | undefined } {
  if (isImageUsage(log)) {
    return {
      text: t("luchikey.usageDetail.image.rowCountSize", {
        count: log.imageCount,
        size: billingSizeText(t, log),
      }),
      title: undefined,
    };
  }
  if (log.imageCount > 0) {
    return {
      text: t("luchikey.usage.records.images", { count: log.imageCount }),
      title: undefined,
    };
  }
  const parts = [
    t("luchikey.usage.records.tokensInOut", {
      input: formatTokens(log.inputTokens, locale),
      output: formatTokens(log.outputTokens, locale),
    }),
  ];
  if (log.cacheReadTokens > 0) {
    parts.push(
      t("luchikey.usageDetail.rowCacheRead", {
        value: formatTokens(log.cacheReadTokens, locale),
      }),
    );
  }
  if (log.cacheCreationTokens > 0) {
    parts.push(
      t("luchikey.usageDetail.rowCacheWrite", {
        value: formatTokens(log.cacheCreationTokens, locale),
      }),
    );
  }
  return {
    text: parts.join(" · "),
    title: t("luchikey.usageDetail.tokensTitle", {
      input: formatCount(log.inputTokens, locale),
      output: formatCount(log.outputTokens, locale),
      read: formatCount(log.cacheReadTokens, locale),
      write: formatCount(log.cacheCreationTokens, locale),
    }),
  };
}

/** 速度行：首字 · 总耗时 · tok/s · 缓存命中率 */
export function rowSpeedLine(
  log: UsageLog,
  showCacheRate: boolean,
  t: TFunction,
  locale: string,
): string {
  const firstMs = displayFirstMs(log);
  const durMs = displayDurationMs(log);
  const tps = outputTps(log);
  const cache = showCacheRate ? formatCacheRate(log) : "";
  return [
    firstMs !== null
      ? t("luchikey.usage.records.firstToken", {
          value: formatDuration(firstMs, locale),
        })
      : null,
    durMs !== null
      ? t("luchikey.usageDetail.duration", {
          value: formatDuration(durMs, locale),
        })
      : null,
    tps !== null
      ? t("luchikey.usage.records.tps", { value: formatTps(tps) })
      : null,
    cache ? t("luchikey.usage.records.cacheRate", { value: cache }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
