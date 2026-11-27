import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Shield } from "lucide-react";
import { QuotaBar } from "@/components/luchikey/kit";
import { formatUsd } from "@/lib/luchikey/format";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { formatResetCountdown } from "@/lib/luchikey/subscription";
import { usePlatformQuotas } from "../account/subscriptionQueries";

export function PlatformQuotasSection() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const query = usePlatformQuotas();
  const quotas = query.data ?? [];
  // 仅当后端为当前账号返回了至少 1 条实际限额（limit > 0）时显示，不打扰无限额用户
  const configured = quotas.filter(
    (item) =>
      item.dailyLimitUsd > 0 ||
      item.weeklyLimitUsd > 0 ||
      item.monthlyLimitUsd > 0,
  );
  const hasResetCountdown = configured.some(
    (item) =>
      (item.dailyLimitUsd > 0 && Boolean(item.dailyWindowResetsAt)) ||
      (item.weeklyLimitUsd > 0 && Boolean(item.weeklyWindowResetsAt)) ||
      (item.monthlyLimitUsd > 0 && Boolean(item.monthlyWindowResetsAt)),
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!hasResetCountdown) return;
    let timer: number | null = null;
    const tick = () => {
      if (document.hidden) return;
      setNowMs(Date.now());
    };
    const syncVisibility = () => {
      if (!document.hidden) {
        setNowMs(Date.now());
        if (timer === null) {
          timer = window.setInterval(tick, 60_000);
        }
      } else if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      if (timer !== null) window.clearInterval(timer);
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, [hasResetCountdown]);

  if (configured.length === 0) return null;

  return (
    <section data-testid="lk-platform-quotas" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <Shield
            className="h-4 w-4 text-[var(--lk-link)]"
            aria-hidden="true"
          />
          <h2 className="m-0 text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]">
            {t("luchikey.subscriptions.platformQuotasTitle")}
          </h2>
        </div>
        <span className="text-[12px] text-[var(--lk-ink-3)]">
          {t("luchikey.subscriptions.platformQuotasHint")}
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {configured.map((item) => {
          const bars = [
            {
              key: "daily",
              label: t("luchikey.subscriptions.windowDaily"),
              used: item.dailyUsageUsd,
              limit: item.dailyLimitUsd,
              resetsAt: item.dailyWindowResetsAt,
            },
            {
              key: "weekly",
              label: t("luchikey.subscriptions.windowWeekly"),
              used: item.weeklyUsageUsd,
              limit: item.weeklyLimitUsd,
              resetsAt: item.weeklyWindowResetsAt,
            },
            {
              key: "monthly",
              label: t("luchikey.subscriptions.windowMonthly"),
              used: item.monthlyUsageUsd,
              limit: item.monthlyLimitUsd,
              resetsAt: item.monthlyWindowResetsAt,
            },
          ].filter((b) => b.limit > 0);

          return (
            <div
              key={item.platform}
              className="lk-row flex flex-col gap-2.5 rounded-[20px] p-4"
            >
              <div className="text-[13.5px] font-bold text-[var(--lk-ink-1)]">
                {formatPlatformName(item.platform, t)}
              </div>
              {bars.map((bar) => {
                const resetMs = bar.resetsAt
                  ? Date.parse(bar.resetsAt)
                  : Number.NaN;
                const expiredWindow =
                  Number.isFinite(resetMs) && nowMs >= resetMs;
                const effectiveUsed = expiredWindow ? 0 : bar.used;
                const percent = Math.max(
                  0,
                  Math.min(100, (effectiveUsed / bar.limit) * 100),
                );
                const tone =
                  percent >= 100
                    ? "exhausted"
                    : percent >= 80
                      ? "warn"
                      : "normal";
                const remMs =
                  Number.isFinite(resetMs) && !expiredWindow
                    ? Math.max(0, resetMs - nowMs)
                    : null;
                const resetText =
                  remMs !== null
                    ? remMs < 60_000
                      ? t("luchikey.subscriptions.resettingSoon")
                      : t("luchikey.subscriptions.resetsIn", {
                          time: formatResetCountdown(remMs, t),
                        })
                    : null;
                const hint = resetText
                  ? `${Math.round(percent)}% · ${resetText}`
                  : `${Math.round(percent)}%`;
                return (
                  <QuotaBar
                    key={bar.key}
                    percent={percent}
                    tone={tone}
                    label={`${bar.label} ${formatUsd(effectiveUsed, locale)} / ${formatUsd(bar.limit, locale)}`}
                    hint={hint}
                  />
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}
