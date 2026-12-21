import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Copy } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import type { UsageLog } from "@/lib/api/relayUsage";
import { copyText } from "@/lib/clipboard";
import {
  customerCachePrices,
  customerCostSnapshot,
  customerCostsUnknown,
} from "@/lib/luchikey/usageCustomerCost";
import {
  formatCost,
  formatDuration,
  formatTokens,
  netCost,
  pricePerMillion,
} from "@/lib/luchikey/usageFormat";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import {
  billingSizeText,
  breakdownText,
  inputSizeText,
  isImageUsage,
  outputSizeText,
  sizeSourceText,
  unitPrice as imageUnitPrice,
} from "@/lib/luchikey/usageImage";
import {
  displayDurationMs,
  displayFirstMs,
  isMeasured,
} from "@/lib/luchikey/usageLatency";
import {
  billedServiceTier,
  formatReasoningEffort,
  requestedTierIfChanged,
  tierLabel,
} from "@/lib/luchikey/usageTier";
import { toast } from "@/lib/toast";
import { requestTypeOf } from "./usageText";
import { UsageTimingWaterfall } from "./UsageTimingWaterfall";
import { useUsageDisplaySettings } from "./useUsageDisplaySettings";

/** 单项花费写几位小数（和网页控制台的详情一样） */
const DETAIL_COST_DIGITS = 8;
/** 每百万 tokens 单价写几位小数 */
const UNIT_PRICE_DIGITS = 4;

/** 一条记录展开后的详情：请求、tokens、图片、花费、耗时、客户端 */
export function UsageLogDetail({ log, id }: { log: UsageLog; id: string }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { showUpstreamResponseModel } = useUsageDisplaySettings();
  const cost = (value: number) => formatCost(value, DETAIL_COST_DIGITS, locale);
  const perMillion = (price: number) =>
    t("luchikey.usageDetail.cost.perMillion", {
      price: formatCost(price, UNIT_PRICE_DIGITS, locale),
    });
  const tokens = (value: number) => formatTokens(value, locale);
  const requestType = requestTypeOf(log);
  const copyRequestId = async () => {
    try {
      await copyText(log.requestId);
      toast.success(t("luchikey.usage.detail.copied"));
    } catch {
      toast.error(t("luchikey.usage.detail.copyFailed"));
    }
  };

  const requestedModel = log.model.trim();
  const responseModel =
    log.responseModel && log.responseModel !== requestedModel
      ? log.responseModel
      : null;
  const upstreamModel =
    showUpstreamResponseModel &&
    log.upstreamResponseModel &&
    log.upstreamResponseModel !== requestedModel
      ? log.upstreamResponseModel
      : null;

  const reasoningLabel = formatReasoningEffort(log.reasoningEffort);
  const billedTier = billedServiceTier(log);
  const changedRequestedTier = requestedTierIfChanged(log);

  const hasImageTokens = log.imageInputTokens > 0 || log.imageOutputTokens > 0;
  const split = log.cacheCreation;
  const hasSplit = split.m5 + split.m30 + split.h1 + split.h12 > 0;
  const totalTokensSum =
    log.inputTokens +
    log.outputTokens +
    log.cacheCreationTokens +
    log.cacheReadTokens;

  const showImageGroup = isImageUsage(log) || log.imageCount > 0;
  const imgBreakdown = breakdownText(log);

  const snap = customerCostSnapshot(log);
  const costsUnknown = customerCostsUnknown(log);
  const unknownTitle = costsUnknown
    ? t("luchikey.usageDetail.cost.unknownTitle")
    : undefined;
  const valOrDash = (amount: number) => (costsUnknown ? "—" : cost(amount));

  const inputCostVal = snap ? (snap.input_cost ?? 0) : log.inputCost;
  const imageInputCostVal = snap
    ? (snap.image_input_cost ?? 0)
    : log.imageInputCost;
  const outputCostVal = snap ? (snap.output_cost ?? 0) : log.outputCost;
  const imageOutputCostVal = snap
    ? (snap.image_output_cost ?? 0)
    : log.imageOutputCost;
  const cacheWriteCostVal = snap
    ? (snap.cache_creation_cost ?? 0)
    : log.cacheCreationCost;
  const cacheReadCostVal = snap
    ? (snap.cache_read_cost ?? 0)
    : log.cacheReadCost;
  const standardCostVal = snap
    ? (snap.total_cost ?? log.totalCost)
    : log.totalCost;
  const billedCostVal = snap
    ? (snap.actual_cost ?? log.actualCost)
    : log.actualCost;
  const multiplierVal = snap
    ? (snap.multiplier ?? log.rateMultiplier)
    : log.rateMultiplier;

  const textInputTokens = log.inputTokens - log.imageInputTokens;
  const inputUnitPrice =
    !costsUnknown &&
    log.billingMode === "token" &&
    !isImageUsage(log) &&
    textInputTokens > 0
      ? pricePerMillion(inputCostVal, textInputTokens)
      : null;
  const imageInputUnitPrice =
    !costsUnknown && log.imageInputTokens > 0
      ? pricePerMillion(imageInputCostVal, log.imageInputTokens)
      : null;

  const textOutputTokens = log.outputTokens - log.imageOutputTokens;
  const outputUnitPrice =
    !costsUnknown && outputCostVal > 0 && textOutputTokens > 0
      ? pricePerMillion(outputCostVal, textOutputTokens)
      : null;
  const imageOutputUnitPrice =
    !costsUnknown && log.imageOutputTokens > 0
      ? pricePerMillion(imageOutputCostVal, log.imageOutputTokens)
      : null;

  const cachePrices = customerCachePrices(log);

  const measured = isMeasured(log);
  const firstMs = displayFirstMs(log);
  const durMs = displayDurationMs(log);

  const cachePriceLabel = (kind: string) => {
    switch (kind) {
      case "read":
        return t("luchikey.usageDetail.cost.cacheReadPrice");
      case "read_image":
        return t("luchikey.usageDetail.cost.imageCacheReadPrice");
      case "write":
        return t("luchikey.usageDetail.cost.cacheWritePrice");
      default:
        return t("luchikey.usageDetail.cost.cacheWriteTtlPrice", {
          ttl: kind.startsWith("write_") ? kind.slice(6) : kind,
        });
    }
  };

  return (
    <div
      id={id}
      className="grid gap-x-6 gap-y-4 rounded-[14px] bg-[var(--lk-page)] px-4 py-3"
      style={{
        gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))",
      }}
    >
      <DetailGroup title={t("luchikey.usage.detail.request")}>
        <div className="flex min-w-0 items-center gap-1.5">
          <code className="lk-num min-w-0 truncate text-[12px] text-[var(--lk-ink-1)]">
            {log.requestId || "—"}
          </code>
          {log.requestId && (
            <PillButton
              size="sm"
              variant="ghost"
              icon={Copy}
              onClick={() => void copyRequestId()}
            >
              {t("luchikey.usage.detail.copy")}
            </PillButton>
          )}
        </div>
        <Line
          label={t("luchikey.usageDetail.responseModel")}
          value={responseModel}
        />
        <Line
          label={t("luchikey.usageDetail.upstreamResponseModel")}
          value={upstreamModel}
        />
        <Line
          label={t("luchikey.usage.detail.endpoint")}
          value={log.endpoint}
        />
        <Line
          label={t("luchikey.usage.detail.type")}
          value={
            log.nativeCompaction
              ? `${t(`luchikey.usage.requestType.${requestType}`)} · ${t("luchikey.usageDetail.compactionSuffix")}`
              : t(`luchikey.usage.requestType.${requestType}`)
          }
        />
        <Line
          label={t("luchikey.usage.detail.billing")}
          value={
            log.billingMode
              ? t(`luchikey.usage.billingMode.${log.billingMode}`, {
                  defaultValue: log.billingMode,
                })
              : null
          }
        />
        <Line
          label={t("luchikey.usage.detail.group")}
          value={
            log.groupName
              ? formatLocalizedGroupName(log.groupName, locale)
              : null
          }
        />
        <Line
          label={t("luchikey.usage.detail.reasoning")}
          value={reasoningLabel}
        />
        {changedRequestedTier ? (
          <>
            <Line
              label={t("luchikey.usageDetail.tier.requestedTier")}
              value={tierLabel(t, changedRequestedTier)}
            />
            <Line
              label={t("luchikey.usageDetail.tier.billedTier")}
              value={tierLabel(t, billedTier)}
            />
          </>
        ) : (
          <Line
            label={t("luchikey.usage.detail.serviceTier")}
            value={tierLabel(t, billedTier)}
          />
        )}
      </DetailGroup>

      <DetailGroup title={t("luchikey.usage.detail.tokens")}>
        <Line
          label={t("luchikey.usage.detail.input")}
          value={tokens(log.inputTokens)}
        />
        <Line
          label={t("luchikey.usage.detail.output")}
          value={tokens(log.outputTokens)}
        />
        <Line
          label={t("luchikey.usage.detail.cacheWrite")}
          value={tokens(log.cacheCreationTokens)}
        />
        {hasSplit && (
          <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.usage.detail.cacheWriteSplit", {
              m5: tokens(split.m5),
              m30: tokens(split.m30),
              h1: tokens(split.h1),
              h12: tokens(split.h12),
            })}
          </p>
        )}
        <Line
          label={t("luchikey.usage.detail.cacheRead")}
          value={tokens(log.cacheReadTokens)}
        />
        <Line
          label={t("luchikey.usageDetail.totalTokens")}
          value={tokens(totalTokensSum)}
        />
        {hasImageTokens && (
          <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.usage.detail.imageTokens", {
              input: tokens(log.imageInputTokens),
              output: tokens(log.imageOutputTokens),
            })}
          </p>
        )}
        {log.cacheTtlOverridden && (
          <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {split.h12 > 0
              ? t("luchikey.usageDetail.ttl12h", {
                  defaultValue: "缓存时长被改写：按 12 小时计费",
                })
              : split.h1 > 0
                ? t("luchikey.usageDetail.ttl1h")
                : split.m30 > 0
                  ? t("luchikey.usageDetail.ttl30m", {
                      defaultValue: "缓存时长被改写：按 30 分钟计费",
                    })
                  : t("luchikey.usageDetail.ttl5m")}
          </p>
        )}
      </DetailGroup>

      {showImageGroup && (
        <DetailGroup title={t("luchikey.usageDetail.image.title")}>
          <Line
            label={t("luchikey.usageDetail.image.title")}
            value={t("luchikey.usageDetail.image.count", {
              count: log.imageCount,
            })}
          />
          <Line
            label={t("luchikey.usageDetail.image.billingSize")}
            value={billingSizeText(t, log)}
          />
          <Line
            label={t("luchikey.usageDetail.image.source")}
            value={sizeSourceText(t, log)}
          />
          <Line
            label={t("luchikey.usageDetail.image.inputSize")}
            value={inputSizeText(t, log)}
          />
          <Line
            label={t("luchikey.usageDetail.image.outputSize")}
            value={outputSizeText(t, log)}
          />
          {imgBreakdown && (
            <Line
              label={t("luchikey.usageDetail.image.breakdown")}
              value={imgBreakdown}
            />
          )}
          <Line
            label={t("luchikey.usageDetail.image.unitPrice")}
            value={valOrDash(
              imageUnitPrice({ ...log, totalCost: standardCostVal }),
            )}
            title={unknownTitle}
          />
          <Line
            label={t("luchikey.usageDetail.image.totalPrice")}
            value={valOrDash(standardCostVal)}
            title={unknownTitle}
          />
        </DetailGroup>
      )}

      <DetailGroup title={t("luchikey.usage.detail.costs")}>
        {snap?.probe_penalty && (
          <Line
            label={t("luchikey.usageDetail.cost.probePenalty")}
            value={`+${cost(snap.probe_penalty.adjustment ?? 0)}`}
          />
        )}
        {snap &&
          snap.image_minimum_charge !== null &&
          snap.image_minimum_charge > 0 && (
            <Line
              label={t("luchikey.usageDetail.cost.minimumCharge")}
              value={
                (snap.image_minimum_charge_adjustment ?? 0) > 0
                  ? `${cost(snap.image_minimum_charge)}${t("luchikey.usageDetail.cost.minimumAdjustment", { amount: cost(snap.image_minimum_charge_adjustment ?? 0) })}`
                  : cost(snap.image_minimum_charge)
              }
            />
          )}
        {(costsUnknown || inputCostVal > 0) && (
          <Line
            label={t("luchikey.usage.detail.input")}
            value={valOrDash(inputCostVal)}
            title={unknownTitle}
          />
        )}
        {inputUnitPrice !== null && (
          <Line
            label={t("luchikey.usageDetail.cost.inputPrice")}
            value={perMillion(inputUnitPrice)}
          />
        )}
        {(costsUnknown || imageInputCostVal > 0) && (
          <Line
            label={t("luchikey.usageDetail.cost.imageInput")}
            value={valOrDash(imageInputCostVal)}
            title={unknownTitle}
          />
        )}
        {imageInputUnitPrice !== null && (
          <Line
            label={t("luchikey.usageDetail.cost.imageInputPrice")}
            value={perMillion(imageInputUnitPrice)}
          />
        )}
        {(costsUnknown || outputCostVal > 0) && (
          <Line
            label={t("luchikey.usage.detail.output")}
            value={valOrDash(outputCostVal)}
            title={unknownTitle}
          />
        )}
        {outputUnitPrice !== null && (
          <Line
            label={t("luchikey.usageDetail.cost.outputPrice")}
            value={perMillion(outputUnitPrice)}
          />
        )}
        {(costsUnknown || imageOutputCostVal > 0) && (
          <Line
            label={t("luchikey.usageDetail.cost.imageOutput")}
            value={valOrDash(imageOutputCostVal)}
            title={unknownTitle}
          />
        )}
        {imageOutputUnitPrice !== null && (
          <Line
            label={t("luchikey.usageDetail.cost.imageOutputPrice")}
            value={perMillion(imageOutputUnitPrice)}
          />
        )}
        {!costsUnknown &&
          (log.billingMode === "per_request" ||
            log.billingMode === "video") && (
            <Line
              label={t("luchikey.usageDetail.cost.perRequest")}
              value={cost(standardCostVal)}
            />
          )}
        {cachePrices.map((row) => (
          <Line
            key={row.kind}
            label={cachePriceLabel(row.kind)}
            value={row.unitPrice !== null ? perMillion(row.unitPrice) : "—"}
          />
        ))}
        {(costsUnknown || cacheWriteCostVal > 0) && (
          <Line
            label={t("luchikey.usage.detail.cacheWrite")}
            value={valOrDash(cacheWriteCostVal)}
            title={unknownTitle}
          />
        )}
        {(costsUnknown || cacheReadCostVal > 0) && (
          <Line
            label={t("luchikey.usage.detail.cacheRead")}
            value={valOrDash(cacheReadCostVal)}
            title={unknownTitle}
          />
        )}
        <Line
          label={t("luchikey.usage.detail.standard")}
          value={valOrDash(standardCostVal)}
          title={unknownTitle}
        />
        <Line
          label={t("luchikey.usage.detail.multiplier")}
          value={`×${multiplierVal}`}
        />
        <Line
          label={t("luchikey.usage.detail.billed")}
          value={cost(billedCostVal)}
        />
        {log.refundedAmount !== null && (
          <Line
            label={t("luchikey.usage.detail.refunded")}
            value={cost(log.refundedAmount)}
          />
        )}
        <Line
          label={t("luchikey.usage.detail.net")}
          value={cost(netCost(log))}
          strong
        />
      </DetailGroup>

      <DetailGroup title={t("luchikey.usage.detail.timing")}>
        <Line
          label={
            measured
              ? t("luchikey.usageDetail.timing.serverFirstToken")
              : t("luchikey.usageDetail.timing.legacyFirstToken")
          }
          value={formatDuration(firstMs, locale)}
          title={
            measured
              ? t("luchikey.usageDetail.timing.serverFirstTokenHint")
              : t("luchikey.usageDetail.timing.legacyHint")
          }
        />
        <Line
          label={
            measured
              ? t("luchikey.usageDetail.timing.serverDuration")
              : t("luchikey.usageDetail.timing.legacyDuration")
          }
          value={formatDuration(durMs, locale)}
          title={
            measured
              ? t("luchikey.usageDetail.timing.serverDurationHint")
              : t("luchikey.usageDetail.timing.legacyHint")
          }
        />
        <UsageTimingWaterfall logId={log.id} fallbackTotalMs={durMs} />
        <Line label={t("luchikey.usage.detail.ip")} value={log.ipAddress} />
        {log.userAgent && (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-[11.5px] font-semibold text-[var(--lk-ink-3)]">
              {t("luchikey.usage.detail.userAgent")}
            </span>
            <span className="break-all text-[12px] leading-4 text-[var(--lk-ink-2)]">
              {log.userAgent}
            </span>
          </div>
        )}
      </DetailGroup>
    </div>
  );
}

function DetailGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <h4 className="m-0 text-[12px] font-extrabold uppercase tracking-[0.02em] text-[var(--lk-ink-3)]">
        {title}
      </h4>
      {children}
    </div>
  );
}

/** 一行「名字 … 值」；没有值时不显示 */
function Line({
  label,
  value,
  strong = false,
  title,
}: {
  label: string;
  value: string | null | undefined;
  strong?: boolean;
  title?: string;
}) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3">
      <span
        title={title}
        className="shrink-0 text-[12px] text-[var(--lk-ink-3)]"
      >
        {label}
      </span>
      <span
        title={title ?? value}
        className={
          strong
            ? "lk-num min-w-0 truncate text-[12.5px] font-extrabold text-[var(--lk-ink-1)]"
            : "lk-num min-w-0 truncate text-[12px] text-[var(--lk-ink-2)]"
        }
      >
        {value}
      </span>
    </div>
  );
}
