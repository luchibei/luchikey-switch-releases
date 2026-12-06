import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import { PillButton, QuotaBar } from "@/components/luchikey/kit";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import { formatUsd } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import {
  canResetQuota,
  canResetRateUsage,
  keyLimitEntries,
  limitEntryLevel,
  quotaBarPercent,
  resetText,
  shownPercent,
  type KeyLimitKind,
  type KeyLimitLevel,
} from "./keyRowModel";
import type { ResetUsageKind } from "./useResetKeyUsage";

const LABEL_KEYS: Record<KeyLimitKind, string> = {
  fiveHour: "luchikey.keys.limit5hLabel",
  daily: "luchikey.keys.limit1dLabel",
  weekly: "luchikey.keys.limit7dLabel",
  quota: "luchikey.keys.quotaLabel",
};

const HINT_CLASS: Record<KeyLimitLevel, string> = {
  normal: "text-[var(--lk-ink-3)]",
  warn: "font-semibold text-[var(--lk-status-warn-fg)]",
  exhausted: "font-semibold text-[var(--lk-status-exhausted-fg)]",
};

export function KeyLimitList({
  id,
  apiKey,
  onResetUsage,
}: {
  id: string;
  apiKey: RelayApiKey;
  onResetUsage?: (kind: ResetUsageKind) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const now = Date.now();
  const entries = keyLimitEntries(apiKey);
  const showQuotaReset = Boolean(onResetUsage && canResetQuota(apiKey));
  const showRateReset = Boolean(onResetUsage && canResetRateUsage(apiKey));

  return (
    <div
      id={id}
      data-testid={`lk-key-limits-${apiKey.id}`}
      className="mt-2.5 flex flex-col gap-2.5 rounded-[14px] bg-[var(--lk-fill)] p-3"
    >
      {entries.map((entry) => {
        const percent = shownPercent(entry.percent);
        const level = limitEntryLevel(entry, apiKey.status);
        const reset = resetText(t, entry.resetAt, now, locale);
        return (
          <div key={entry.kind} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-[12px] leading-4">
              <span className="font-semibold text-[var(--lk-ink-2)]">
                {t(LABEL_KEYS[entry.kind])}
              </span>
              <span className="lk-num font-bold text-[var(--lk-ink-1)]">
                {formatUsd(entry.used, locale)} /{" "}
                {formatUsd(entry.limit, locale)}
              </span>
            </div>
            <div
              className={cn(
                "lk-num flex flex-wrap items-center gap-1 text-[11.5px] leading-4",
                HINT_CLASS[level],
              )}
            >
              <span>{t("luchikey.kit.quotaUsed", { percent })}</span>
              {reset && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{reset}</span>
                </>
              )}
            </div>
            <QuotaBar
              percent={quotaBarPercent(entry.percent)}
              tone={level}
              className="h-2"
            />
          </div>
        );
      })}
      {(showQuotaReset || showRateReset) && (
        <div className="flex flex-wrap gap-2 pt-0.5">
          {showQuotaReset && (
            <PillButton
              variant="soft"
              size="sm"
              icon={RotateCcw}
              onClick={() => onResetUsage?.("quota")}
            >
              {t("luchikey.keyTools.reset.menuQuota")}
            </PillButton>
          )}
          {showRateReset && (
            <PillButton
              variant="soft"
              size="sm"
              icon={RotateCcw}
              onClick={() => onResetUsage?.("rate")}
            >
              {t("luchikey.keyTools.reset.menuRate")}
            </PillButton>
          )}
        </div>
      )}
    </div>
  );
}
