import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Clock, Infinity as InfinityIcon, TriangleAlert } from "lucide-react";
import { QuotaBar } from "@/components/luchikey/kit";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import { formatUsd } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { KeyLimitList } from "./KeyLimitList";
import {
  canResetRateUsage,
  keyLimitEntries,
  keyLimitView,
  limitEntryLevel,
  quotaBarPercent,
  resetText as formatResetText,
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

/** 「$3.20 / $5.00」中间的斜线：只是符号，不分语言 */
const AMOUNT_SEPARATOR = " / ";

const HINT_CLASS: Record<KeyLimitLevel, string> = {
  normal: "font-semibold text-[var(--lk-ink-3)]",
  warn: "font-bold text-[var(--lk-status-warn-fg)]",
  exhausted: "font-bold text-[var(--lk-status-exhausted-fg)]",
};

/**
 * Key 行最下面的额度：「5 小时额度 $3.20 / $5.00 … 已用 64% · 11/23 06:20 重置」加一条 12px 的
 * 额度条。显示用得最满的那一项；用完是橙色，80% 起是琥珀色；没设限额时只写「不限额」。
 * 设了 ≥2 项限额时提供「全部限额（N）」展开。
 */
export function KeyLimit({
  apiKey,
  onResetUsage,
}: {
  apiKey: RelayApiKey;
  onResetUsage?: (kind: ResetUsageKind) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const entries = keyLimitEntries(apiKey);
  const view = keyLimitView(apiKey);

  if (!view) {
    return (
      <p className="m-0 mt-3 flex items-center gap-1.5 text-[12.5px] font-semibold leading-[18px] text-[var(--lk-ink-3)]">
        <InfinityIcon
          aria-hidden="true"
          className="lk-icon h-3.5 w-3.5 shrink-0"
        />
        {t("luchikey.keys.noLimit")}
      </p>
    );
  }

  // 语气按写出来的整数算：写着「已用 80%」就是提醒色，和文字对得上
  const percent = shownPercent(view.percent);
  const level = limitEntryLevel(view, apiKey.status);
  const label = t(LABEL_KEYS[view.kind]);
  const usedText = t("luchikey.kit.quotaUsed", { percent });
  const resetText = formatResetText(t, view.resetAt, Date.now(), locale);
  const showInlineWindowReset =
    Boolean(onResetUsage) &&
    view.kind !== "quota" &&
    percent >= 100 &&
    canResetRateUsage(apiKey);

  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-[12.5px] leading-[18px]">
        <span className="min-w-0 text-[var(--lk-ink-2)]">
          <span className="me-2 font-semibold text-[var(--lk-ink-3)]">
            {label}
          </span>
          <span className="lk-num font-extrabold text-[var(--lk-ink-1)]">
            {formatUsd(view.used, locale)}
          </span>
          <span className="lk-num">
            {AMOUNT_SEPARATOR}
            {formatUsd(view.limit, locale)}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span
            className={cn(
              "lk-num flex shrink-0 items-center gap-[5px] whitespace-nowrap",
              HINT_CLASS[level],
            )}
          >
            {level === "warn" && (
              <TriangleAlert
                aria-hidden="true"
                className="lk-icon h-[13px] w-[13px] shrink-0"
              />
            )}
            {usedText}
            {resetText && (
              <>
                <span aria-hidden="true">·</span>
                <Clock
                  aria-hidden="true"
                  className="lk-icon h-[13px] w-[13px] shrink-0"
                />
                {resetText}
              </>
            )}
          </span>
          {showInlineWindowReset && (
            <button
              type="button"
              onClick={() => onResetUsage?.("rate")}
              className="text-[12px] font-semibold text-[var(--lk-link)] underline-offset-2 hover:underline"
            >
              {t("luchikey.keyTools.limits.resetWindowShort")}
            </button>
          )}
          {entries.length >= 2 && (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setExpanded((value) => !value)}
              className="text-[12px] font-semibold text-[var(--lk-link)] underline-offset-2 hover:underline"
            >
              {t("luchikey.keyTools.limits.all", { count: entries.length })}
            </button>
          )}
        </span>
      </div>
      <QuotaBar
        className="mt-2"
        percent={quotaBarPercent(view.percent)}
        tone={level}
        ariaLabel={`${label} ${usedText}`}
        data-level={level}
      />
      {expanded && entries.length >= 2 && (
        <KeyLimitList id={listId} apiKey={apiKey} onResetUsage={onResetUsage} />
      )}
    </div>
  );
}
