import { useTranslation } from "react-i18next";
import { QuotaBar } from "@/components/luchikey/kit";
import type { PlatformQuota } from "@/lib/api/relayPlatformQuotas";
import { formatUsd } from "@/lib/luchikey/format";
import { quotaWindows, type QuotaWindow } from "@/lib/luchikey/platformQuota";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { formatResetCountdown } from "@/lib/luchikey/subscription";

const WINDOW_LABEL_KEY: Record<QuotaWindow, string> = {
  daily: "luchikey.subscriptions.windowDaily",
  weekly: "luchikey.subscriptions.windowWeekly",
  monthly: "luchikey.subscriptions.windowMonthly",
};

interface PlatformQuotaBarsProps {
  quota: PlatformQuota;
  nowMs: number;
}

/** 单个平台的限额进度条组（含 limit=0 的已禁用满条与统一说明） */
export function PlatformQuotaBars({ quota, nowMs }: PlatformQuotaBarsProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const windows = quotaWindows(quota, nowMs);
  if (windows.length === 0) return null;

  const hasDisabled = windows.some((w) => w.state === "disabled");
  const platformName = formatPlatformName(quota.platform, t);

  return (
    <div className="flex flex-col gap-2">
      {windows.map((bar) => {
        const windowLabel = t(WINDOW_LABEL_KEY[bar.window]);
        if (bar.state === "disabled") {
          const disabledLabel = t(
            "luchikey.subscriptions.platformQuotaDisabled",
          );
          return (
            <QuotaBar
              key={bar.window}
              percent={100}
              tone="exhausted"
              label={windowLabel}
              hint={disabledLabel}
              ariaLabel={`${platformName} ${windowLabel} ${disabledLabel}`}
            />
          );
        }
        const resetText =
          bar.resetInMs !== null
            ? bar.resetInMs < 60_000
              ? t("luchikey.subscriptions.resettingSoon")
              : t("luchikey.subscriptions.resetsIn", {
                  time: formatResetCountdown(bar.resetInMs, t),
                })
            : null;
        const hint = resetText
          ? `${Math.round(bar.percent)}% · ${resetText}`
          : `${Math.round(bar.percent)}%`;
        return (
          <QuotaBar
            key={bar.window}
            percent={bar.percent}
            tone={bar.tone}
            label={`${windowLabel} ${formatUsd(bar.used, locale)} / ${formatUsd(bar.limit, locale)}`}
            hint={hint}
          />
        );
      })}
      {hasDisabled && (
        <p className="m-0 text-[12px] leading-4 text-[var(--lk-status-exhausted-fg)]">
          {t("luchikey.subscriptions.platformQuotaDisabledHint")}
        </p>
      )}
    </div>
  );
}
