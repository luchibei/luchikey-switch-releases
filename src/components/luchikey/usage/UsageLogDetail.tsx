import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Copy } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import type { UsageLog } from "@/lib/api/relayUsage";
import { copyText } from "@/lib/clipboard";
import {
  formatCost,
  formatDuration,
  formatTokens,
  netCost,
} from "@/lib/luchikey/usageFormat";
import { toast } from "@/lib/toast";
import { requestTypeOf } from "./usageText";

/** 单项花费写几位小数（和网页控制台的详情一样） */
const DETAIL_COST_DIGITS = 8;

/** 一条记录展开后的详情：请求、tokens、花费、耗时、客户端 */
export function UsageLogDetail({ log, id }: { log: UsageLog; id: string }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const cost = (value: number) => formatCost(value, DETAIL_COST_DIGITS, locale);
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
  const hasImageTokens = log.imageInputTokens > 0 || log.imageOutputTokens > 0;
  const imageCost = log.imageInputCost + log.imageOutputCost;
  const split = log.cacheCreation;
  const hasSplit = split.m5 + split.m30 + split.h1 + split.h12 > 0;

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
          label={t("luchikey.usage.detail.endpoint")}
          value={log.endpoint}
        />
        <Line
          label={t("luchikey.usage.detail.type")}
          value={t(`luchikey.usage.requestType.${requestType}`)}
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
        <Line label={t("luchikey.usage.detail.group")} value={log.groupName} />
        <Line
          label={t("luchikey.usage.detail.reasoning")}
          value={log.reasoningEffort}
        />
        <Line
          label={t("luchikey.usage.detail.serviceTier")}
          value={log.serviceTier}
        />
        <Line
          label={t("luchikey.usage.detail.multiplier")}
          value={`×${log.rateMultiplier}`}
        />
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
            {t("luchikey.usage.detail.ttlOverridden")}
          </p>
        )}
      </DetailGroup>
      <DetailGroup title={t("luchikey.usage.detail.costs")}>
        <Line
          label={t("luchikey.usage.detail.input")}
          value={cost(log.inputCost)}
        />
        <Line
          label={t("luchikey.usage.detail.output")}
          value={cost(log.outputCost)}
        />
        <Line
          label={t("luchikey.usage.detail.cacheWrite")}
          value={cost(log.cacheCreationCost)}
        />
        <Line
          label={t("luchikey.usage.detail.cacheRead")}
          value={cost(log.cacheReadCost)}
        />
        {imageCost > 0 && (
          <Line
            label={t("luchikey.usage.detail.imageCost")}
            value={cost(imageCost)}
          />
        )}
        <Line
          label={t("luchikey.usage.detail.standard")}
          value={cost(log.totalCost)}
        />
        <Line
          label={t("luchikey.usage.detail.billed")}
          value={cost(log.actualCost)}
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
          label={t("luchikey.usage.detail.firstToken")}
          value={formatDuration(log.firstTokenMs, locale)}
        />
        <Line
          label={t("luchikey.usage.detail.duration")}
          value={formatDuration(log.durationMs, locale)}
        />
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
}: {
  label: string;
  value: string | null | undefined;
  strong?: boolean;
}) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3">
      <span className="shrink-0 text-[12px] text-[var(--lk-ink-3)]">
        {label}
      </span>
      <span
        title={value}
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
