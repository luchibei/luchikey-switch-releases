import { useTranslation } from "react-i18next";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import {
  Activity,
  CircleDollarSign,
  DatabaseZap,
  Gauge,
  Hash,
  RotateCw,
  Timer,
} from "lucide-react";
import {
  FormErrorAlert,
  PillButton,
  StatTile,
} from "@/components/luchikey/kit";
import type { RelayModelPricing } from "@/lib/api/relayPricing";
import type { UsageStats } from "@/lib/api/relayUsage";
import { formatCount } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  cacheHitRate,
  formatCost,
  formatDuration,
  formatPercent,
  formatTokens,
} from "@/lib/luchikey/usageFormat";
import { relayQueryKeys, useRelayDashboard } from "../account/queries";

const TILE_GRID_STYLE = {
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
} as const;
/** 合计金额写几位小数（和网页控制台一样） */
const TOTAL_COST_DIGITS = 4;

/** 合计：请求、tokens、花费（划掉的是标准价）、平均耗时、缓存命中 */
export function UsageStatTiles({
  query,
}: {
  query: UseQueryResult<UsageStats, unknown>;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const stats = query.data;
  const dashboard = useRelayDashboard();
  const rpm = dashboard.data?.rpm;
  const tpm = dashboard.data?.tpm;
  const showRate = rpm !== undefined || tpm !== undefined;
  const cachedPricing = queryClient.getQueryData<RelayModelPricing>(
    relayQueryKeys.pricing,
  );
  const currencyMeta = cachedPricing?.currency;
  const showCnyParity =
    currencyMeta?.walletCurrency?.trim().toUpperCase() === "CNY" &&
    (currencyMeta.walletUnitValue === 1 || currencyMeta.walletUnitValue === 0);

  if (!stats) {
    if (query.isError) {
      return (
        <div className="flex flex-wrap items-center gap-3">
          <FormErrorAlert>
            {t("luchikey.usage.stats.loadFailed", {
              error: relayErrorMessage(t, query.error),
            })}
          </FormErrorAlert>
          <PillButton
            variant="outline"
            icon={RotateCw}
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t("luchikey.home.retry")}
          </PillButton>
        </div>
      );
    }
    return (
      <div aria-hidden="true" className="grid gap-3" style={TILE_GRID_STYLE}>
        {[0, 1, 2, 3, 4].map((index) => (
          <div
            key={index}
            className="h-[92px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
          />
        ))}
      </div>
    );
  }

  const showStandard =
    stats.standardCost > 0 &&
    Math.abs(stats.standardCost - stats.actualCost) >= 0.00005;
  const savedAmount = stats.standardCost - stats.actualCost;
  const showSavings = showStandard && savedAmount >= 0.00005;
  const savedPercent = showSavings
    ? Math.max(
        1,
        Math.min(99, Math.round((savedAmount / stats.standardCost) * 100)),
      )
    : 0;

  return (
    <div className="flex flex-col gap-3">
      {query.isError && (
        <div className="flex flex-wrap items-center gap-3">
          <FormErrorAlert>
            {t("luchikey.usage.stats.loadFailed", {
              error: relayErrorMessage(t, query.error),
            })}
          </FormErrorAlert>
          <PillButton
            variant="outline"
            size="sm"
            icon={RotateCw}
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t("luchikey.home.retry")}
          </PillButton>
        </div>
      )}
      <div
        aria-busy={query.isFetching || undefined}
        className="lk-panel grid gap-3 p-3"
        style={TILE_GRID_STYLE}
      >
        <StatTile
          icon={Activity}
          tone="blue"
          label={t("luchikey.usage.stats.requests")}
          value={formatCount(stats.requests, locale)}
        />
        <StatTile
          icon={Hash}
          tone="purple"
          label={t("luchikey.usage.stats.tokens")}
          value={formatTokens(stats.totalTokens, locale)}
          hint={t("luchikey.usage.stats.tokensDetail", {
            input: formatTokens(stats.inputTokens, locale),
            output: formatTokens(stats.outputTokens, locale),
            read: formatTokens(stats.cacheReadTokens, locale),
            write: formatTokens(stats.cacheCreationTokens, locale),
          })}
        />
        <StatTile
          icon={CircleDollarSign}
          tone="green"
          label={t("luchikey.usage.stats.cost")}
          value={formatCost(stats.actualCost, TOTAL_COST_DIGITS, locale)}
          hint={
            showStandard || showCnyParity ? (
              <span className="flex flex-col gap-0.5">
                {showStandard && (
                  <span>
                    {t("luchikey.usage.stats.standardCost", {
                      amount: formatCost(
                        stats.standardCost,
                        TOTAL_COST_DIGITS,
                        locale,
                      ),
                    })}
                  </span>
                )}
                {showSavings && (
                  <span className="font-semibold text-[var(--lk-status-ok-fg)]">
                    {t("luchikey.usage.stats.costSaved", {
                      amount: formatCost(
                        savedAmount,
                        TOTAL_COST_DIGITS,
                        locale,
                      ),
                      percent: savedPercent,
                    })}
                  </span>
                )}
                {showCnyParity && (
                  <span>{t("luchikey.usage.stats.costParity")}</span>
                )}
              </span>
            ) : undefined
          }
        />
        <StatTile
          icon={Timer}
          tone="amber"
          label={t("luchikey.usage.stats.duration")}
          value={formatDuration(
            stats.requests > 0 ? stats.averageDurationMs : null,
            locale,
          )}
        />
        <StatTile
          icon={DatabaseZap}
          tone="cyan"
          label={t("luchikey.usage.stats.cacheRate")}
          value={formatPercent(cacheHitRate(stats), locale)}
        />
        {showRate && (
          <StatTile
            icon={Gauge}
            tone="slate"
            label={t("luchikey.dashboard.loadLabel")}
            value={t("luchikey.dashboard.loadValue", {
              rpm: formatCount(rpm ?? 0, locale),
            })}
            hint={t("luchikey.dashboard.loadHint", {
              tpm: formatTokens(tpm ?? 0, locale),
            })}
          />
        )}
      </div>
    </div>
  );
}
