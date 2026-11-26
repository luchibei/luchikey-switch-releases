import { useTranslation } from "react-i18next";
import { Shield } from "lucide-react";
import { QuotaBar } from "@/components/luchikey/kit";
import { formatUsd } from "@/lib/luchikey/format";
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
  if (configured.length === 0) return null;

  return (
    <section data-testid="lk-platform-quotas" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <Shield
            className="h-4 w-4 text-[var(--lk-accent)]"
            aria-hidden="true"
          />
          <h2 className="m-0 text-[15px] font-bold text-[var(--lk-ink-1)]">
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
            },
            {
              key: "weekly",
              label: t("luchikey.subscriptions.windowWeekly"),
              used: item.weeklyUsageUsd,
              limit: item.weeklyLimitUsd,
            },
            {
              key: "monthly",
              label: t("luchikey.subscriptions.windowMonthly"),
              used: item.monthlyUsageUsd,
              limit: item.monthlyLimitUsd,
            },
          ].filter((b) => b.limit > 0);

          return (
            <div
              key={item.platform}
              className="lk-row flex flex-col gap-2.5 rounded-[20px] p-4"
            >
              <div className="text-[13.5px] font-bold uppercase tracking-wide text-[var(--lk-ink-1)]">
                {item.platform}
              </div>
              {bars.map((bar) => {
                const percent = Math.min(100, (bar.used / bar.limit) * 100);
                const tone =
                  percent >= 100
                    ? "exhausted"
                    : percent >= 80
                      ? "warn"
                      : "normal";
                return (
                  <QuotaBar
                    key={bar.key}
                    percent={percent}
                    tone={tone}
                    label={`${bar.label} ${formatUsd(bar.used, locale)} / ${formatUsd(bar.limit, locale)}`}
                    hint={`${Math.round(percent)}%`}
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
