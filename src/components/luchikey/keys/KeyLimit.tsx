import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Clock, Infinity as InfinityIcon, TriangleAlert } from "lucide-react";
import { QuotaBar } from "@/components/luchikey/kit";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import {
  keyLimitLevel,
  keyLimitView,
  quotaBarPercent,
  shownPercent,
  type KeyLimitKind,
  type KeyLimitLevel,
} from "./keyRowModel";

const LABEL_KEYS: Record<KeyLimitKind, string> = {
  fiveHour: "luchikey.keys.limit5hLabel",
  daily: "luchikey.keys.limit1dLabel",
  weekly: "luchikey.keys.limit7dLabel",
  quota: "luchikey.keys.quotaLabel",
};

/** 「$3.20 / $5.00」中间的斜线：只是符号，不分语言 */
const AMOUNT_SEPARATOR = " / ";

/**
 * 快用完（90% 起）的额度条：套件的额度条只有正常、用完两种，这里把条的颜色变量换成提醒色
 * （变量会继承到条里面；深浅主题跟着 --lk-status-warn-* 变）。
 */
const WARN_BAR_STYLE = {
  "--lk-quota-from": "var(--lk-status-warn-dot)",
  "--lk-quota-to": "var(--lk-status-warn-dot)",
  "--lk-quota-track": "var(--lk-status-warn-bg)",
} as CSSProperties;

const HINT_CLASS: Record<KeyLimitLevel, string> = {
  normal: "font-semibold text-[var(--lk-ink-3)]",
  warn: "font-bold text-[var(--lk-status-warn-fg)]",
  exhausted: "font-bold text-[var(--lk-status-exhausted-fg)]",
};

/**
 * Key 行最下面的额度：「5 小时额度 $3.20 / $5.00 … 已用 64% · 11/23 06:20 重置」加一条 12px 的
 * 额度条。显示用得最满的那一项；用完是橙色，90% 起是琥珀色；没设限额时只写「不限额」。
 */
export function KeyLimit({ apiKey }: { apiKey: RelayApiKey }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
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

  // 语气按写出来的整数算：写着「已用 90%」就是提醒色，和文字对得上
  const percent = shownPercent(view.percent);
  const level = keyLimitLevel(percent, apiKey.status);
  const label = t(LABEL_KEYS[view.kind]);
  const usedText = t("luchikey.kit.quotaUsed", { percent });
  const resetText = view.resetAt
    ? t("luchikey.keys.resetAt", {
        time: formatDateTime(view.resetAt, locale),
      })
    : null;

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
        <span
          className={cn(
            "flex shrink-0 items-center gap-[5px] whitespace-nowrap",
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
      </div>
      <QuotaBar
        className="mt-2"
        percent={quotaBarPercent(view.percent)}
        tone={level === "exhausted" ? "exhausted" : "normal"}
        ariaLabel={`${label} ${usedText}`}
        data-level={level}
        style={level === "warn" ? WARN_BAR_STYLE : undefined}
      />
    </div>
  );
}
