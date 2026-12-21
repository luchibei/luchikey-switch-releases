import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { QuotaBar } from "@/components/luchikey/kit";
import type { RelaySubscription } from "@/lib/api/relaySubscriptions";
import { formatUsd } from "@/lib/luchikey/format";
import {
  formatResetCountdown,
  subscriptionWindowProgress,
} from "@/lib/luchikey/subscription";

export function SubscriptionBars({
  subscription,
  nowMs,
}: {
  subscription: RelaySubscription;
  nowMs?: number;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [fallbackNow, setFallbackNow] = useState(() => Date.now());
  useEffect(() => {
    if (nowMs !== undefined) return;
    let timer: number | null = null;
    const tick = () => {
      if (!document.hidden) setFallbackNow(Date.now());
    };
    const start = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = window.setInterval(tick, 60_000);
    };
    const onVisibility = () => {
      if (!document.hidden) {
        setFallbackNow(Date.now());
        start();
      } else if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timer !== null) window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [nowMs]);
  const effectiveNow = nowMs ?? fallbackNow;
  const rows = subscriptionWindowProgress(subscription, effectiveNow);

  // 跨午夜/窗口重置边界时立即触发刷新，避免等满 60 秒才清零
  const nextResetAtMs = rows.reduce<number | null>((earliest, row) => {
    if (row.resetsAtMs === null || row.resetsAtMs <= effectiveNow) {
      return earliest;
    }
    return earliest === null
      ? row.resetsAtMs
      : Math.min(earliest, row.resetsAtMs);
  }, null);
  useEffect(() => {
    if (nowMs !== undefined || nextResetAtMs === null) return;
    const delayMs = Math.max(10, nextResetAtMs - Date.now() + 20);
    if (delayMs > 24 * 60 * 60 * 1000) return;
    const timer = window.setTimeout(() => {
      if (!document.hidden) setFallbackNow(Date.now());
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [nowMs, nextResetAtMs]);

  if (rows.length === 0) {
    return (
      <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
        {t("luchikey.subscriptions.unlimited")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {rows.map((row) => {
        const labelKey =
          row.kind === "daily"
            ? "luchikey.subscriptions.windowDaily"
            : row.kind === "weekly"
              ? "luchikey.subscriptions.windowWeekly"
              : "luchikey.subscriptions.windowMonthly";
        const limitText =
          row.limitUsd !== null
            ? `${formatUsd(row.usedUsd, locale)} / ${formatUsd(row.limitUsd, locale)}`
            : formatUsd(row.usedUsd, locale);
        const hint = row.isOneTime
          ? row.oneTimeEndsAtMs !== null && row.oneTimeEndsAtMs !== undefined
            ? row.oneTimeEndsAtMs <= effectiveNow
              ? t("luchikey.subscriptions.oneTimeExpired")
              : t("luchikey.subscriptions.oneTimeEndsIn", {
                  time: formatResetCountdown(
                    row.oneTimeEndsAtMs - effectiveNow,
                    t,
                  ),
                })
            : undefined
          : row.remainingMs !== null
            ? row.remainingMs < 60_000
              ? t("luchikey.subscriptions.resettingSoon")
              : t("luchikey.subscriptions.resetsIn", {
                  time: formatResetCountdown(row.remainingMs, t),
                })
            : undefined;
        const tone =
          row.limitUsd !== null
            ? row.percent >= 100
              ? "exhausted"
              : row.percent >= 80
                ? "warn"
                : "normal"
            : "normal";

        return (
          <QuotaBar
            key={row.kind}
            percent={row.limitUsd !== null ? row.percent : 0}
            tone={tone}
            label={`${t(labelKey)} ${limitText}`}
            hint={hint}
          />
        );
      })}
    </div>
  );
}
