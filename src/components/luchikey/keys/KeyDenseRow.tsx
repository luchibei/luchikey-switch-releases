import { useId } from "react";
import { useTranslation } from "react-i18next";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { maskKey } from "@/lib/luchikey/keyTools";
import type { KeyRowProps } from "./KeyRow";
import { KeyRiskBadge } from "./keyRiskBadge";
import { KeyRowActions } from "./KeyRowActions";
import { keyCardTone, keyGroupText, keyStatusPillTone } from "./keyRowModel";
import { keyRowView, RECOVER_ICON } from "./keyRowView";
import { KeyTestResultLine } from "./KeyTestResultLine";
import { KEY_TEST_IDLE } from "./keyTestModel";

/**
 * 紧凑列表的一行（Key 多时用）：平台色条、名字和打码的 Key、状态、分组、今日花费和最近使用、
 * 操作。和 Key 卡同一套操作与补救按钮；列表窄时收起分组那一栏。
 */
export function KeyDenseRow({
  apiKey,
  groups,
  groupRates,
  usage,
  applying,
  applyLocked = false,
  compact,
  onUseFor,
  onDelete,
  onEdit,
  onShowUsage,
  onShowPrices,
  onToggleStatus,
  toggling = false,
  riskCount = 0,
  testState = KEY_TEST_IDLE,
  onTest,
  onDismissTest,
  onUseElsewhere,
  onRecover,
}: KeyRowProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const titleId = useId();
  const view = keyRowView(t, apiKey, groups, Date.now());
  const tone = keyCardTone(apiKey, groups);
  const lastUsed = apiKey.lastUsedAt
    ? t("luchikey.keyTools.lastUsed", {
        time: formatDateTime(apiKey.lastUsedAt, locale),
      })
    : t("luchikey.keyTools.neverUsed");

  return (
    <article
      data-testid={`lk-key-${apiKey.id}`}
      data-dense="true"
      aria-labelledby={titleId}
      className="lk-row flex flex-col gap-2 py-2.5 pe-3 ps-3 [--lk-radius-card:18px]"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="h-9 w-1.5 shrink-0 rounded-full"
          style={{ background: `var(--lk-key-${tone}-from)` }}
        />
        <div className="min-w-0 flex-[1_1_160px]">
          <div className="flex min-w-0 items-center gap-2">
            <h2
              id={titleId}
              title={apiKey.name}
              className="m-0 min-w-0 truncate text-[14px] font-extrabold leading-5 text-[var(--lk-ink-1)]"
            >
              {apiKey.name}
            </h2>
            <StatusPill
              size="sm"
              tone={keyStatusPillTone(view.effectiveStatus)}
            >
              {view.effectiveStatusText}
            </StatusPill>
            <KeyRiskBadge keyId={apiKey.id} count={riskCount} />
          </div>
          <p className="m-0 truncate font-mono text-[12px] leading-4 text-[var(--lk-ink-3)]">
            {maskKey(apiKey.key)}
          </p>
        </div>
        {!compact && (
          <p className="m-0 min-w-0 flex-[1_1_140px] truncate text-[12.5px] text-[var(--lk-ink-2)]">
            {keyGroupText(t, apiKey, groups, groupRates)}
          </p>
        )}
        <div className="flex w-[118px] shrink-0 flex-col items-end text-[12px] leading-4">
          <span className="lk-num font-semibold text-[var(--lk-ink-1)]">
            {usage
              ? t("luchikey.keys.todayCost", {
                  amount: formatUsd(usage.todayActualCost, locale),
                })
              : "—"}
          </span>
          <span className="max-w-full truncate text-[var(--lk-ink-3)]">
            {lastUsed}
          </span>
        </div>
        {view.recover && onRecover && (
          <PillButton
            variant="soft"
            size="sm"
            icon={RECOVER_ICON[view.recover]}
            className="h-[28px] shrink-0 px-2.5 text-[12px]"
            onClick={() => view.recover && onRecover(view.recover)}
          >
            {t(`luchikey.keyTools.recover.${view.recover}`)}
          </PillButton>
        )}
        <KeyRowActions
          apiKeyValue={apiKey.key}
          options={view.options}
          applying={applying}
          applyLocked={applyLocked}
          onUseFor={onUseFor}
          onDelete={onDelete}
          onEdit={onEdit}
          onShowUsage={onShowUsage}
          onShowPrices={onShowPrices}
          onToggleStatus={onToggleStatus}
          active={apiKey.status === "active"}
          toggleable={
            apiKey.status === "active" || apiKey.status === "inactive"
          }
          toggling={toggling}
          onTest={onTest}
          testing={testState.phase === "running"}
          onUseElsewhere={onUseElsewhere}
        />
      </div>
      {onTest && (
        <KeyTestResultLine
          apiKey={apiKey}
          state={testState}
          onRetry={onTest}
          onDismiss={onDismissTest}
        />
      )}
    </article>
  );
}
