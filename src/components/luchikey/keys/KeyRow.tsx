import { memo, useId } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert, RotateCcw, ShieldCheck } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { KeyCardFace, PillButton, StatusPill } from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import type {
  RelayApiKey,
  RelayGroup,
  RelayKeyUsage,
} from "@/lib/api/relayAccount";
import type { KeyConcurrencyItem } from "@/lib/api/relayKeyConcurrency";
import { keyAllowedModels } from "@/lib/api/relayKeyEdit";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import type { RelayAppId } from "@/config/edition";
import { formatUsd } from "@/lib/luchikey/format";
import { maskKey } from "@/lib/luchikey/keyTools";
import { formatAppList } from "@/lib/luchikey/relay";
import { isStudioManagedKey } from "@/lib/luchikey/studioKeys";
import { cn } from "@/lib/utils";
import { GroupQuickChange } from "./GroupQuickChange";
import { KeyDetails } from "./KeyDetails";
import { ipShieldLabel, type KeyQueuePolicy } from "./keyDetailsModel";
import { KeyFacts } from "./KeyFacts";
import { KeyLimit } from "./KeyLimit";
import { KeyRiskBadge } from "./keyRiskBadge";
import { useAcknowledgedKeyRiskCount } from "./keyRiskQuery";
import type { EditKeyFocusField } from "./EditKeyDialog";
import {
  KeyRowActions,
  KeyRowContextMenu,
  keyMenuActions,
} from "./KeyRowActions";
import {
  keyCardTone,
  keyExpiryFullText,
  keyExpiryText,
  keyGroupText,
  keyRiskSignals,
  keyStatusPillTone,
  resolveKeyGroupsById,
} from "./keyRowModel";
import { keyRowView, RECOVER_ICON } from "./keyRowView";
import { KeyTestResultLine } from "./KeyTestResultLine";
import {
  KEY_TEST_IDLE,
  type KeyTestRepairAction,
  type KeyTestState,
} from "./keyTestModel";
import type { ResetUsageKind } from "./useResetKeyUsage";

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
  /** 页级预构建的分组索引 Map，传入后行内分组查表 O(1) */
  groupsById?: ReadonlyMap<number, RelayGroup>;
  groupRates?: RelayGroupRates;
  usage: RelayKeyUsage | undefined;
  concurrency?: KeyConcurrencyItem;
  queuePolicy?: KeyQueuePolicy;
  queuePolicyLoading?: boolean;
  queuePolicyError?: boolean;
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
   * 「风险」优先用页级 Map 传入的 `acknowledgedRiskCount`，未传时再从同一份查询里看出来，显示成灰色
   */
  riskCount?: number;
  /** 这把 Key 有几条已知晓但未解除的风险提醒（页级 Map 查好传入，避免每行重复订阅查询） */
  acknowledgedRiskCount?: number;
  /** 列表渲染统一时间戳（避免每行重复 Date.now） */
  now?: number;
  /** 「测试连接」的状态和结果（就地显示在这把 Key 下面） */
  testState?: KeyTestState;
  onTest?: () => void;
  onDismissTest?: () => void;
  onTestRepair?: (action: KeyTestRepairAction) => void;
  accountBalance?: number;
  /** 在其他软件中使用 */
  onUseElsewhere?: () => void;
  /** 一键补救（额度用完 → 调整额度，已过期 → 续期）：打开编辑并聚焦那一项 */
  onRecover?: (field: EditKeyFocusField) => void;
  onResetUsage?: (kind: ResetUsageKind) => void;
  /** 多选模式 */
  selection?: { checked: boolean; onToggle: () => void };
}

/**
 * 一把 Key：左边是按分组平台上色的卡面（打码的 Key、名字、有效期），右边是名字和状态、
 * 操作、分组 / 可用于 / 花费，最下面是额度条。放不下时明细换到卡面下面。
 * 在行上右键（或焦点在行里时按 Shift+F10 / 菜单键）弹出和「⋯」同一组操作。
 */
export const KeyRow = memo(function KeyRow(props: KeyRowProps) {
  if (props.acknowledgedRiskCount !== undefined) {
    return (
      <KeyRowBody
        props={props}
        acknowledgedRiskCount={props.acknowledgedRiskCount}
      />
    );
  }
  return <KeyRowWithRiskQuery props={props} />;
});

function KeyRowWithRiskQuery({ props }: { props: KeyRowProps }) {
  const acknowledgedRiskCount = useAcknowledgedKeyRiskCount(props.apiKey.id);
  return (
    <KeyRowBody props={props} acknowledgedRiskCount={acknowledgedRiskCount} />
  );
}

function KeyRowBody({
  props,
  acknowledgedRiskCount,
}: {
  props: KeyRowProps;
  acknowledgedRiskCount: number;
}) {
  const {
    apiKey,
    groups,
    groupsById,
    groupRates,
    usage,
    concurrency,
    queuePolicy,
    queuePolicyLoading,
    queuePolicyError,
    inUseBy,
    applying,
    applyLocked = false,
    compact,
    onUseFor,
    riskCount = 0,
    now,
    testState = KEY_TEST_IDLE,
    onTest,
    onDismissTest,
    onTestRepair,
    accountBalance,
    onRecover,
    onResetUsage,
    selection,
  } = props;
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const titleId = useId();
  const resolvedGroups = groupsById
    ? resolveKeyGroupsById(apiKey, groupsById)
    : undefined;
  const rowGroups = resolvedGroups ?? groups;
  const primaryGroup = groupsById
    ? apiKey.groupId != null
      ? groupsById.get(apiKey.groupId)
      : undefined
    : groups.find((g) => g.id === apiKey.groupId);
  const subType = (primaryGroup ?? apiKey.group)?.subscriptionType;
  const isSubscriptionGroup = Boolean(subType && subType !== "standard");
  const currentNow = now ?? Date.now();
  const {
    effectiveStatus,
    effectiveStatusText,
    usable,
    options,
    recover,
    canResetQuota,
  } = keyRowView(t, apiKey, rowGroups, currentNow);
  const groupText = keyGroupText(t, apiKey, rowGroups, groupRates, locale);
  const risks = keyRiskSignals(apiKey, groups, currentNow);
  const menu = keyMenuActions(props, currentNow);

  const shield = ipShieldLabel(
    t,
    apiKey.ipWhitelist?.length ?? 0,
    apiKey.ipBlacklist?.length ?? 0,
  );
  const allowedModels = keyAllowedModels(
    apiKey as typeof apiKey & { allowedModels?: readonly string[] | null },
  );
  const concurrencyLimit = apiKey.concurrencyLimit ?? 0;
  const maxWaiting = queuePolicy?.maxWaiting ?? 0;
  const currentConcurrency = concurrency?.currentConcurrency ?? 0;
  const currentWaiting = concurrency?.currentWaiting ?? 0;

  return (
    <KeyRowContextMenu titleId={titleId} menu={menu}>
      <article
        data-testid={`lk-key-${apiKey.id}`}
        aria-labelledby={titleId}
        className={cn(
          "lk-row flex flex-wrap items-center gap-y-4 py-4 pe-[18px] ps-4",
          ROW_RADIUS_CLASS,
          compact ? "gap-x-4" : "gap-x-[22px]",
        )}
      >
        {selection && (
          <Checkbox
            aria-label={t("luchikey.keyTools.bulk.selectOne", {
              name: apiKey.name,
            })}
            checked={selection.checked}
            onCheckedChange={() => selection.onToggle()}
          />
        )}
        <KeyCardFace
          tone={keyCardTone(apiKey, rowGroups)}
          name={apiKey.name}
          maskedKey={maskKey(apiKey.key)}
          expiry={keyExpiryText(t, apiKey.expiresAt, locale, currentNow)}
          expiryTone={
            keyExpiryFullText(t, apiKey.expiresAt, currentNow).expired
              ? "danger"
              : "normal"
          }
          ariaLabel={[
            apiKey.name,
            maskKey(apiKey.key),
            keyExpiryFullText(t, apiKey.expiresAt, currentNow).text,
          ].join(" · ")}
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
                {shield && (
                  <span
                    role="img"
                    aria-label={shield}
                    title={shield}
                    className="inline-flex shrink-0 items-center text-[var(--lk-ink-2)]"
                  >
                    <ShieldCheck
                      aria-hidden="true"
                      className="h-[15px] w-[15px]"
                    />
                  </span>
                )}
                <StatusPill
                  tone={keyStatusPillTone(effectiveStatus)}
                  icon={
                    effectiveStatus === "quota_exhausted"
                      ? CircleAlert
                      : undefined
                  }
                >
                  {effectiveStatusText}
                </StatusPill>
                {isSubscriptionGroup && (
                  <StatusPill tone="info">
                    {t("luchikey.subscriptions.keySubTag")}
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
                {effectiveStatus === "quota_exhausted" &&
                  canResetQuota &&
                  onResetUsage && (
                    <PillButton
                      variant="soft"
                      size="sm"
                      icon={RotateCcw}
                      className="h-[26px] px-2.5 text-[12px]"
                      onClick={() => onResetUsage("quota")}
                    >
                      {t("luchikey.keyTools.reset.buttonQuota")}
                    </PillButton>
                  )}
              </div>
              {(inUseBy.length > 0 ||
                riskCount > 0 ||
                acknowledgedRiskCount > 0 ||
                currentConcurrency > 0 ||
                currentWaiting > 0 ||
                allowedModels.length > 0 ||
                risks.expiringSoonDays !== null ||
                risks.quotaNearLimitPercent !== null ||
                risks.groupRemoved) && (
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                  {risks.groupRemoved && (
                    <StatusPill tone="warn">
                      {t("luchikey.keyTools.riskBadge.groupRemoved")}
                    </StatusPill>
                  )}
                  {risks.expiringSoonDays !== null && (
                    <StatusPill tone="warn">
                      {risks.expiringSoonDays === 0
                        ? t("luchikey.keyTools.riskBadge.expiringToday")
                        : t("luchikey.keyTools.riskBadge.expiringSoon", {
                            days: risks.expiringSoonDays,
                          })}
                    </StatusPill>
                  )}
                  {risks.quotaNearLimitPercent !== null && (
                    <StatusPill tone="warn">
                      {t("luchikey.keyTools.riskBadge.quotaNearLimit", {
                        percent: risks.quotaNearLimitPercent,
                      })}
                    </StatusPill>
                  )}
                  {allowedModels.length > 0 &&
                    (onRecover ? (
                      <button
                        type="button"
                        aria-label={t(
                          "luchikey.keyTools.allowedModels.clickToEdit",
                        )}
                        title={allowedModels.join(", ")}
                        onClick={() => onRecover("models")}
                        className="cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
                      >
                        <StatusPill tone="info">
                          {allowedModels.length === 1
                            ? t("luchikey.keyTools.allowedModels.badgeSingle", {
                                model: allowedModels[0],
                              })
                            : t("luchikey.keyTools.allowedModels.badge", {
                                count: allowedModels.length,
                              })}
                        </StatusPill>
                      </button>
                    ) : (
                      <StatusPill tone="info" title={allowedModels.join(", ")}>
                        {allowedModels.length === 1
                          ? t("luchikey.keyTools.allowedModels.badgeSingle", {
                              model: allowedModels[0],
                            })
                          : t("luchikey.keyTools.allowedModels.badge", {
                              count: allowedModels.length,
                            })}
                      </StatusPill>
                    ))}
                  {currentConcurrency > 0 && (
                    <StatusPill
                      tone={
                        concurrencyLimit > 0 &&
                        currentConcurrency >= concurrencyLimit
                          ? "warn"
                          : "info"
                      }
                    >
                      <span className="lk-num">
                        {concurrencyLimit > 0
                          ? t("luchikey.keyConcurrency.activeOf", {
                              n: currentConcurrency,
                              limit: concurrencyLimit,
                            })
                          : t("luchikey.keyConcurrency.active", {
                              n: currentConcurrency,
                            })}
                      </span>
                    </StatusPill>
                  )}
                  {currentWaiting > 0 && (
                    <StatusPill tone="warn">
                      <span className="lk-num">
                        {maxWaiting > 0
                          ? `${t("luchikey.keyConcurrency.waitingOf", {
                              n: currentWaiting,
                              max: maxWaiting,
                            })}${
                              currentWaiting >= maxWaiting
                                ? ` · ${t("luchikey.keyConcurrency.queueFull")}`
                                : ""
                            }`
                          : t("luchikey.keyConcurrency.waiting", {
                              n: currentWaiting,
                            })}
                      </span>
                    </StatusPill>
                  )}
                  <KeyRiskBadge
                    keyId={apiKey.id}
                    count={riskCount}
                    acknowledgedCount={acknowledgedRiskCount}
                  />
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
              menu={menu}
            />
          </div>
          <KeyFacts
            groupText={groupText}
            groupNode={
              <GroupQuickChange
                apiKey={apiKey}
                groups={groups}
                groupRates={groupRates}
                inUseBy={inUseBy}
                disabled={isStudioManagedKey(apiKey) || applying !== null}
                onOpenMultiEdit={() => onRecover?.("group")}
                onEditKey={props.onEdit}
              >
                {groupText}
              </GroupQuickChange>
            }
            primaryGroup={primaryGroup ?? apiKey.group}
            usable={usable}
            allowedModels={allowedModels}
            todayText={
              usage
                ? t("luchikey.keys.todayCost", {
                    amount: formatUsd(usage.todayActualCost, locale),
                  })
                : undefined
            }
            monthText={
              usage
                ? t("luchikey.keyTools.details.monthCost", {
                    amount: formatUsd(usage.totalActualCost, locale),
                  })
                : undefined
            }
          />
          <KeyDetails
            apiKey={apiKey}
            primaryGroup={primaryGroup ?? apiKey.group}
            queuePolicy={queuePolicy}
            queuePolicyLoading={queuePolicyLoading}
            queuePolicyError={queuePolicyError}
          />
          <KeyLimit apiKey={apiKey} onResetUsage={onResetUsage} />
          {onTest && (
            <KeyTestResultLine
              className="mt-3"
              apiKey={apiKey}
              state={testState}
              accountBalance={accountBalance}
              onRepair={onTestRepair}
              onRetry={onTest}
              onDismiss={onDismissTest}
            />
          )}
        </div>
      </article>
    </KeyRowContextMenu>
  );
}
