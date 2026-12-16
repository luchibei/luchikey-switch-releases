import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ChartColumn, ListOrdered, RotateCw } from "lucide-react";
import {
  BarChart,
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  PillButton,
  StatTile,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import { KEY_DAILY_DAYS } from "@/lib/api/relayUsage";
import { formatCount } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  bucketLabel,
  fillDays,
  formatAxis,
  formatMetric,
  spokenBucketLabel,
} from "@/lib/luchikey/usageChart";
import { formatTokens } from "@/lib/luchikey/usageFormat";
import { localTimezone } from "@/lib/luchikey/usageRange";
import { useKeyDailyUsage } from "../usage/useAccountUsage";

interface KeyUsageDialogProps {
  /** 看哪把 Key；null 时对话框关着 */
  apiKey: RelayApiKey | null;
  onClose: () => void;
  /** 「在用量页看明细」：只看这把 Key 的记录 */
  onViewRecords?: (key: RelayApiKey) => void;
}

const TILE_GRID_STYLE = {
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 140px), 1fr))",
} as const;

/** 一把 Key 近 30 天的用量：合计和每天的花费（最后一根是今天） */
export function KeyUsageDialog({
  apiKey,
  onClose,
  onViewRecords,
}: KeyUsageDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={apiKey !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-w-[560px]"
        data-testid="lk-key-usage-dialog"
      >
        <DialogHeading
          icon={ChartColumn}
          tone="purple"
          title={t("luchikey.keyUsage.title")}
          description={
            apiKey
              ? t("luchikey.keyUsage.subtitle", {
                  name: apiKey.name,
                  days: KEY_DAILY_DAYS,
                })
              : ""
          }
        />
        {apiKey && <KeyUsageBody apiKey={apiKey} />}
        <DialogActions>
          <PillButton variant="muted" onClick={onClose}>
            {t("common.close")}
          </PillButton>
          {apiKey && onViewRecords && (
            <PillButton
              icon={ListOrdered}
              onClick={() => onViewRecords(apiKey)}
            >
              {t("luchikey.keyUsage.viewRecords")}
            </PillButton>
          )}
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

function KeyUsageBody({ apiKey }: { apiKey: RelayApiKey }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const timezone = useMemo(localTimezone, []);
  const daily = useKeyDailyUsage(apiKey.id, timezone);

  if (!daily.data) {
    return (
      <div className="max-h-[min(54vh,480px)] overflow-y-auto px-7 py-3">
        {daily.isError ? (
          <div className="flex flex-col items-start gap-2">
            <FormErrorAlert>
              {t("luchikey.keyUsage.loadFailed", {
                error: relayErrorMessage(t, daily.error),
              })}
            </FormErrorAlert>
            <PillButton
              variant="outline"
              size="sm"
              icon={RotateCw}
              loading={daily.isFetching}
              onClick={() => void daily.refetch()}
            >
              {t("luchikey.home.retry")}
            </PillButton>
          </div>
        ) : (
          <div
            aria-hidden="true"
            className="h-[240px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
          />
        )}
      </div>
    );
  }

  const days = fillDays(
    daily.data.days,
    daily.data.startDate,
    KEY_DAILY_DAYS,
    (date) => ({ date, requests: 0, totalTokens: 0, actualCost: 0 }),
  );
  const totals = days.reduce(
    (sum, day) => ({
      requests: sum.requests + day.requests,
      totalTokens: sum.totalTokens + day.totalTokens,
      actualCost: sum.actualCost + day.actualCost,
    }),
    { requests: 0, totalTokens: 0, actualCost: 0 },
  );
  // 横轴写短的「11/28」，详情行和读屏写完整的「11月28日」；最后一天都写「今天」
  const points = days.map((day, index) => {
    const today = index === days.length - 1;
    return {
      key: day.date,
      label: today
        ? t("luchikey.keyUsage.today")
        : bucketLabel(day.date, "day"),
      detailLabel: today
        ? t("luchikey.keyUsage.today")
        : spokenBucketLabel(day.date, "day", locale),
      value: day.actualCost,
    };
  });
  const spoken = points
    .map(
      (point) =>
        `${point.detailLabel} ${formatMetric(point.value, "cost", locale)}`,
    )
    .join(t("luchikey.home.weekListSeparator"));

  return (
    <div className="flex max-h-[min(54vh,480px)] flex-col gap-4 overflow-y-auto px-7 py-3">
      <div
        className="lk-panel grid gap-3 rounded-[20px] p-3"
        style={TILE_GRID_STYLE}
      >
        <StatTile
          label={t("luchikey.keyUsage.requests")}
          value={formatCount(totals.requests, locale)}
        />
        <StatTile
          label={t("luchikey.keyUsage.tokens")}
          value={formatTokens(totals.totalTokens, locale)}
        />
        <StatTile
          label={t("luchikey.keyUsage.cost")}
          value={formatMetric(totals.actualCost, "cost", locale)}
          hint={t("luchikey.keyUsage.totals", { days: KEY_DAILY_DAYS })}
        />
      </div>
      {totals.requests > 0 || totals.actualCost > 0 ? (
        <BarChart
          points={points}
          highlightLast
          formatValue={(value) => formatMetric(value, "cost", locale)}
          formatTick={(value) => formatAxis(value, "cost", locale)}
          ariaLabel={t("luchikey.keyUsage.chartLabel", {
            days: KEY_DAILY_DAYS,
            points: spoken,
          })}
        />
      ) : (
        <p className="m-0 py-8 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.keyUsage.empty", { days: KEY_DAILY_DAYS })}
        </p>
      )}
    </div>
  );
}
