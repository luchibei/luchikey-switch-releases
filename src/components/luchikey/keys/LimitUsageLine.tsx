import { useTranslation } from "react-i18next";
import { QuotaBar } from "@/components/luchikey/kit";
import { clampPercent } from "@/components/luchikey/kit";
import { formatUsd } from "@/lib/luchikey/format";
import {
  formatUsdPrecise,
  limitEntryLevel,
  quotaBarPercent,
  resetText,
  type KeyLimitKind,
} from "./keyRowModel";

const LABEL_KEYS: Record<KeyLimitKind, string> = {
  fiveHour: "luchikey.keys.limit5hLabel",
  daily: "luchikey.keys.limit1dLabel",
  weekly: "luchikey.keys.limit7dLabel",
  quota: "luchikey.keys.quotaLabel",
};

export function LimitUsageLine({
  kind,
  used,
  limit,
  resetAt = null,
  status = "active",
  precise = false,
  showLabel = false,
}: {
  kind: KeyLimitKind;
  used: number;
  limit: number;
  resetAt?: string | null;
  status?: string;
  precise?: boolean;
  showLabel?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  if (limit <= 0) return null;

  const percent = clampPercent((used / limit) * 100);
  const level = limitEntryLevel({ kind, percent }, status);
  const usedText = precise
    ? formatUsdPrecise(used, locale)
    : formatUsd(used, locale);
  const limitText = formatUsd(limit, locale);
  const reset = resetText(t, resetAt, Date.now(), locale);
  const summary = `${t("luchikey.keyTools.limits.usedOf", {
    used: usedText,
    limit: limitText,
  })}${reset ? ` · ${reset}` : ""}`;

  return (
    <div className="flex flex-col gap-1">
      {showLabel ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-[11.5px] leading-4">
          <span className="font-semibold text-[var(--lk-ink-2)]">
            {t(LABEL_KEYS[kind])}
          </span>
          <span className="lk-num text-[var(--lk-ink-3)]">{summary}</span>
        </div>
      ) : (
        <p className="lk-num m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
          {summary}
        </p>
      )}
      <QuotaBar
        percent={quotaBarPercent(percent)}
        tone={level}
        className="h-1.5"
      />
    </div>
  );
}
