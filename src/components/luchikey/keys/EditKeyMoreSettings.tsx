import { useId } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, RotateCcw } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import { cn } from "@/lib/utils";
import type { KeyFormValues } from "./editKeyForm";
import { KeyLimitInputs } from "./KeyLimitInputs";
import { canResetRateUsage } from "./keyRowModel";
import { queuePolicyText, type KeyQueuePolicy } from "./keyDetailsModel";
import { LimitUsageLine } from "./LimitUsageLine";

/** 「更多设置」：IP 名单、并发、三个时段的花费上限与用量进度、清零按钮 */
export function EditKeyMoreSettings({
  apiKey,
  open,
  onToggle,
  values,
  set,
  onResetRateUsage,
  queuePolicy,
  queuePolicyLoading,
  queuePolicyError,
}: {
  apiKey: RelayApiKey;
  open: boolean;
  onToggle: () => void;
  values: KeyFormValues;
  set: <K extends keyof KeyFormValues>(
    field: K,
    value: KeyFormValues[K],
  ) => void;
  onResetRateUsage: () => void;
  queuePolicy?: KeyQueuePolicy;
  queuePolicyLoading?: boolean;
  queuePolicyError?: boolean;
}) {
  const { t } = useTranslation();
  const panelId = useId();
  const ids = {
    ipWhitelist: useId(),
    ipBlacklist: useId(),
    concurrencyLimit: useId(),
    rateLimit5h: useId(),
    rateLimit1d: useId(),
    rateLimit7d: useId(),
  };

  return (
    <div className="lk-panel p-1.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
        className="flex w-full items-center justify-between rounded-[16px] px-3 py-2 text-start text-[13.5px] font-bold text-[var(--lk-ink-1)] hover:bg-[var(--lk-fill)]"
      >
        {t("luchikey.keyEdit.more")}
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "lk-icon h-4 w-4 text-[var(--lk-ink-icon)] motion-safe:transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div
          id={panelId}
          className="flex flex-col gap-3 rounded-[16px] bg-[var(--lk-page)] p-3"
        >
          <KeyLimitInputs
            ids={ids}
            values={values}
            onChange={(field, value) => set(field, value)}
          />
          <p className="m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
            {queuePolicyText(
              t,
              Number(values.concurrencyLimit.trim()) || 0,
              queuePolicy,
              { loading: queuePolicyLoading, error: queuePolicyError },
            )}
          </p>
          {(apiKey.rateLimit5h > 0 ||
            apiKey.rateLimit1d > 0 ||
            apiKey.rateLimit7d > 0) && (
            <div className="flex flex-col gap-2 border-t border-[var(--lk-line)] pt-2">
              {apiKey.rateLimit5h > 0 && (
                <LimitUsageLine
                  kind="fiveHour"
                  used={apiKey.usage5h}
                  limit={apiKey.rateLimit5h}
                  resetAt={apiKey.reset5hAt}
                  showLabel
                />
              )}
              {apiKey.rateLimit1d > 0 && (
                <LimitUsageLine
                  kind="daily"
                  used={apiKey.usage1d}
                  limit={apiKey.rateLimit1d}
                  resetAt={apiKey.reset1dAt}
                  showLabel
                />
              )}
              {apiKey.rateLimit7d > 0 && (
                <LimitUsageLine
                  kind="weekly"
                  used={apiKey.usage7d}
                  limit={apiKey.rateLimit7d}
                  resetAt={apiKey.reset7dAt}
                  showLabel
                />
              )}
            </div>
          )}
          {canResetRateUsage(apiKey) && (
            <div className="flex">
              <PillButton
                type="button"
                variant="soft"
                size="sm"
                icon={RotateCcw}
                onClick={onResetRateUsage}
              >
                {t("luchikey.keyTools.reset.buttonRateClear")}
              </PillButton>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
