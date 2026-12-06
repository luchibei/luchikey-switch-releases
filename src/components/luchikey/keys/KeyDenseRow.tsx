import { useId } from "react";
import { useTranslation } from "react-i18next";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { PillButton, StatusPill, ToolGlyph } from "@/components/luchikey/kit";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { maskKey } from "@/lib/luchikey/keyTools";
import { formatAppList } from "@/lib/luchikey/relay";
import type { KeyRowProps } from "./KeyRow";
import { KeyRiskBadge } from "./keyRiskBadge";
import {
  KeyRowActions,
  KeyRowContextMenu,
  keyMenuActions,
} from "./KeyRowActions";
import { keyCardTone, keyGroupText, keyStatusPillTone } from "./keyRowModel";
import { keyRowView, RECOVER_ICON } from "./keyRowView";
import { KeyTestResultLine } from "./KeyTestResultLine";
import { KEY_TEST_IDLE } from "./keyTestModel";

/**
 * 紧凑列表的一行（Key 多时用）：平台色条、名字和打码的 Key、状态、分组、今日花费和最近使用、
 * 操作。和 Key 卡同一套操作、补救按钮和右键菜单；列表窄时收起分组那一栏。
 */
export function KeyDenseRow(props: KeyRowProps) {
  const {
    apiKey,
    groups,
    groupRates,
    usage,
    inUseBy,
    applying,
    applyLocked = false,
    compact,
    onUseFor,
    riskCount = 0,
    testState = KEY_TEST_IDLE,
    onTest,
    onDismissTest,
    onRecover,
  } = props;
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const titleId = useId();
  const view = keyRowView(t, apiKey, groups, Date.now());
  const tone = keyCardTone(apiKey, groups);
  const groupText = keyGroupText(t, apiKey, groups, groupRates);
  const lastUsed = apiKey.lastUsedAt
    ? t("luchikey.keyTools.lastUsed", {
        time: formatDateTime(apiKey.lastUsedAt, locale),
      })
    : t("luchikey.keyTools.neverUsed");
  const menu = keyMenuActions(props);

  return (
    <KeyRowContextMenu titleId={titleId} menu={menu}>
      <article
        data-testid={`lk-key-${apiKey.id}`}
        data-dense="true"
        aria-labelledby={titleId}
        className="lk-row flex flex-col gap-2 py-2.5 pe-3 ps-3 [--lk-radius-card:18px]"
      >
        <div className="flex items-center gap-3">
          {tone === "default" ? (
            <span
              aria-hidden="true"
              className="h-9 w-1.5 shrink-0 rounded-full"
              style={{ background: `var(--lk-key-${tone}-from)` }}
            />
          ) : (
            <ToolGlyph app={tone} size={16} />
          )}
          <div className="min-w-0 flex-[1_1_160px]">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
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
              {inUseBy.length > 0 && (
                <StatusPill size="sm" tone="cyan">
                  {t("luchikey.keys.inUse", {
                    apps: formatAppList(
                      inUseBy.map((app) => APP_DISPLAY_NAME[app]),
                      locale,
                    ),
                  })}
                </StatusPill>
              )}
            </div>
            <p className="m-0 flex min-w-0 gap-1 text-[12px] leading-4 text-[var(--lk-ink-3)]">
              <span className="shrink-0 font-mono">{maskKey(apiKey.key)}</span>
              {compact && (
                <span className="min-w-0 truncate" title={groupText}>
                  · {groupText}
                </span>
              )}
            </p>
          </div>
          {!compact && (
            <p className="m-0 min-w-0 flex-[1_1_140px] truncate text-[12.5px] text-[var(--lk-ink-2)]">
              {groupText}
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
            menu={menu}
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
    </KeyRowContextMenu>
  );
}
