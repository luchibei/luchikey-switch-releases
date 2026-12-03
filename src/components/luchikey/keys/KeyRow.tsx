import { useId } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { KeyCardFace, PillButton, StatusPill } from "@/components/luchikey/kit";
import type {
  RelayApiKey,
  RelayGroup,
  RelayKeyUsage,
} from "@/lib/api/relayAccount";
import type { KeyConcurrencyItem } from "@/lib/api/relayKeyConcurrency";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import type { RelayAppId } from "@/config/edition";
import { formatUsd } from "@/lib/luchikey/format";
import { maskKey } from "@/lib/luchikey/keyTools";
import { formatAppList } from "@/lib/luchikey/relay";
import { cn } from "@/lib/utils";
import { KeyFacts } from "./KeyFacts";
import { KeyLimit } from "./KeyLimit";
import { KeyRiskBadge } from "./keyRiskBadge";
import { useAcknowledgedKeyRiskCount } from "./keyRiskQuery";
import type { EditKeyFocusField } from "./EditKeyDialog";
import { KeyRowActions } from "./KeyRowActions";
import {
  keyCardTone,
  keyExpiryText,
  keyGroupText,
  keyStatusPillTone,
  keyStatusText,
} from "./keyRowModel";
import { keyRowView, RECOVER_ICON } from "./keyRowView";
import { KeyTestResultLine } from "./KeyTestResultLine";
import { KEY_TEST_IDLE, type KeyTestState } from "./keyTestModel";

/** 卡面宽度：照效果图 196；列表窄（窗口 1100 宽以下）时 168。高度按比例 */
const FACE_WIDTH = 196;
const FACE_WIDTH_COMPACT = 168;

/**
 * 效果图里 Key 行的圆角是 26（一般的列表行 24）：.lk-row 的圆角读这个变量，
 * 在行上就地改值，不用 !important 去压 kit.css
 */
const ROW_RADIUS_CLASS = "[--lk-radius-card:26px]";

export interface KeyRowProps {
  apiKey: RelayApiKey;
  groups: RelayGroup[];
  groupRates?: RelayGroupRates;
  usage: RelayKeyUsage | undefined;
  concurrency?: KeyConcurrencyItem;
  /** 正在用这把 Key 的工具 */
  inUseBy: RelayAppId[];
  /** 正在给哪个工具配置（这一行的「用于…」显示转圈） */
  applying: RelayAppId | null;
  /** 别的 Key 正在配置：这一行的「用于…」先禁用（一次只配一个） */
  applyLocked?: boolean;
  /** 列表窄：卡面缩小一档、和明细之间的空隙收窄 */
  compact: boolean;
  onUseFor: (app: RelayAppId) => void;
  onDelete: () => void;
  onEdit: () => void;
  onShowUsage: () => void;
  onShowPrices?: () => void;
  onToggleStatus: () => void;
  /** 正在启用 / 停用这把 Key */
  toggling?: boolean;
  /**
   * 这把 Key 有几条没知晓的风险提醒（有就在名字旁边显示琥珀色的「风险」）。都知晓过、还没解除的，
   * 「风险」自己从同一份查询里看出来，显示成灰色
   */
  riskCount?: number;
  /** 「测试连接」的状态和结果（就地显示在这把 Key 下面） */
  testState?: KeyTestState;
  onTest?: () => void;
  onDismissTest?: () => void;
  /** 在其他软件中使用 */
  onUseElsewhere?: () => void;
  /** 一键补救（额度用完 → 调整额度，已过期 → 续期）：打开编辑并聚焦那一项 */
  onRecover?: (field: EditKeyFocusField) => void;
}

/**
 * 一把 Key：左边是按分组平台上色的卡面（打码的 Key、名字、有效期），右边是名字和状态、
 * 操作、分组 / 可用于 / 花费，最下面是额度条。放不下时明细换到卡面下面。
 */
export function KeyRow({
  apiKey,
  groups,
  groupRates,
  usage,
  concurrency,
  inUseBy,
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
  const acknowledgedRiskCount = useAcknowledgedKeyRiskCount(apiKey.id);
  const statusText = keyStatusText(t, apiKey.status);
  const primaryGroup = groups.find((g) => g.id === apiKey.groupId);
  const subType = (primaryGroup ?? apiKey.group)?.subscriptionType;
  const isSubscriptionGroup = Boolean(subType && subType !== "standard");
  const { isExpiredByTime, usable, options, recover } = keyRowView(
    t,
    apiKey,
    groups,
    Date.now(),
  );

  return (
    <article
      data-testid={`lk-key-${apiKey.id}`}
      aria-labelledby={titleId}
      className={cn(
        "lk-row flex flex-wrap items-center gap-y-4 py-4 pe-[18px] ps-4",
        ROW_RADIUS_CLASS,
        compact ? "gap-x-4" : "gap-x-[22px]",
      )}
    >
      <KeyCardFace
        tone={keyCardTone(apiKey, groups)}
        name={apiKey.name}
        maskedKey={maskKey(apiKey.key)}
        expiry={keyExpiryText(t, apiKey.expiresAt, locale)}
        width={compact ? FACE_WIDTH_COMPACT : FACE_WIDTH}
      />
      <div className="min-w-0 flex-[1_1_280px]">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="min-w-0 flex-[1_1_160px]">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <h2
                id={titleId}
                title={apiKey.name}
                className="m-0 min-w-0 max-w-full truncate text-[17px] font-extrabold leading-6 text-[var(--lk-ink-1)]"
              >
                {apiKey.name}
              </h2>
              <StatusPill
                tone={keyStatusPillTone(apiKey.status)}
                icon={
                  apiKey.status === "quota_exhausted" ? CircleAlert : undefined
                }
              >
                {statusText}
              </StatusPill>
              {isSubscriptionGroup && (
                <StatusPill tone="info">
                  {t("luchikey.subscriptions.keySubTag")}
                </StatusPill>
              )}
              {isExpiredByTime && (
                <StatusPill tone="warn">
                  {t("luchikey.subscriptions.keyExpiredTag")}
                </StatusPill>
              )}
              {recover && onRecover && (
                <PillButton
                  variant="soft"
                  size="sm"
                  icon={RECOVER_ICON[recover]}
                  className="h-[26px] px-2.5 text-[12px]"
                  onClick={() => onRecover(recover)}
                >
                  {t(`luchikey.keyTools.recover.${recover}`)}
                </PillButton>
              )}
            </div>
            {(inUseBy.length > 0 ||
              riskCount > 0 ||
              acknowledgedRiskCount > 0 ||
              (concurrency?.currentConcurrency ?? 0) > 0 ||
              (concurrency?.currentWaiting ?? 0) > 0) && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                {concurrency && concurrency.currentConcurrency > 0 && (
                  <StatusPill tone="info">
                    <span className="lk-num">
                      {t("luchikey.keyConcurrency.active", {
                        n: concurrency.currentConcurrency,
                      })}
                    </span>
                  </StatusPill>
                )}
                {concurrency && concurrency.currentWaiting > 0 && (
                  <StatusPill tone="warn">
                    <span className="lk-num">
                      {t("luchikey.keyConcurrency.waiting", {
                        n: concurrency.currentWaiting,
                      })}
                    </span>
                  </StatusPill>
                )}
                <KeyRiskBadge keyId={apiKey.id} count={riskCount} />
                {inUseBy.length > 0 && (
                  <StatusPill tone="cyan">
                    {t("luchikey.keys.inUse", {
                      apps: formatAppList(
                        inUseBy.map((app) => APP_DISPLAY_NAME[app]),
                        locale,
                      ),
                    })}
                  </StatusPill>
                )}
              </div>
            )}
          </div>
          <KeyRowActions
            apiKeyValue={apiKey.key}
            options={options}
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
        <KeyFacts
          groupText={keyGroupText(t, apiKey, groups, groupRates)}
          usable={usable}
          todayText={
            usage
              ? t("luchikey.keys.todayCost", {
                  amount: formatUsd(usage.todayActualCost, locale),
                })
              : undefined
          }
        />
        <KeyLimit apiKey={apiKey} />
        {onTest && (
          <KeyTestResultLine
            className="mt-3"
            apiKey={apiKey}
            state={testState}
            onRetry={onTest}
            onDismiss={onDismissTest}
          />
        )}
      </div>
    </article>
  );
}
