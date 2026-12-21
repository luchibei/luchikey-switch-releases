import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, SearchX, Sparkles } from "lucide-react";
import {
  DashedAddRow,
  PillButton,
  RoundBadge,
} from "@/components/luchikey/kit";
import type {
  RelayApiKey,
  RelayGroup,
  RelayKeyUsage,
} from "@/lib/api/relayAccount";
import type { KeyConcurrencyItem } from "@/lib/api/relayKeyConcurrency";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import type { RelayAppId } from "@/config/edition";
import { splitStudioManagedKeys } from "@/lib/luchikey/studioKeys";
import { cn } from "@/lib/utils";
import { useOpenStudio } from "../studio/useOpenStudio";
import type { EditKeyFocusField } from "./EditKeyDialog";
import { KeyDenseRow } from "./KeyDenseRow";
import type { KeyQueuePolicy } from "./keyDetailsModel";
import { KeyRow } from "./KeyRow";
import type { KeyTestRepairAction, KeyTestState } from "./keyTestModel";
import type { ApplyingKey } from "./useApplyKeyTo";
import type { ResetUsageKind } from "./useResetKeyUsage";
import { buildToolKeysIndex, type ToolKeyState } from "./useToolKeys";

const EMPTY_APPS: RelayAppId[] = [];

interface KeyListHandlers {
  onUseFor: (key: RelayApiKey, app: RelayAppId) => void;
  onDelete: (key: RelayApiKey) => void;
  onEdit: (key: RelayApiKey) => void;
  onShowUsage: (key: RelayApiKey) => void;
  onShowPrices?: (key: RelayApiKey) => void;
  onToggleStatus: (key: RelayApiKey) => void;
  onTest?: (key: RelayApiKey) => void;
  onDismissTest?: (key: RelayApiKey) => void;
  onTestRepair?: (key: RelayApiKey, action: KeyTestRepairAction) => void;
  onUseElsewhere?: (key: RelayApiKey) => void;
  onRecover?: (key: RelayApiKey, field: EditKeyFocusField) => void;
  onResetUsage?: (key: RelayApiKey, kind: ResetUsageKind) => void;
  onToggleSelect?: (key: RelayApiKey) => void;
}

interface KeyListProps extends KeyListHandlers {
  keys: readonly RelayApiKey[];
  groups: RelayGroup[];
  groupRates?: RelayGroupRates;
  usageById: ReadonlyMap<number, RelayKeyUsage>;
  concurrencyById?: ReadonlyMap<number, KeyConcurrencyItem>;
  queuePolicy?: KeyQueuePolicy;
  queuePolicyLoading?: boolean;
  queuePolicyError?: boolean;
  toolKeys: Record<RelayAppId, ToolKeyState>;
  /** 正在给哪把 Key 配置哪个工具 */
  applying: ApplyingKey | null;
  compact: boolean;
  /** 分组列表到了才能新建 */
  canCreate: boolean;
  onCreate: () => void;
  /** 正在启用 / 停用的那把 Key */
  togglingId: number | null;
  /** 每把 Key 有几条没知晓的风险提醒（Key 卡上显示「风险」） */
  riskCounts?: ReadonlyMap<number, number>;
  /** 每把 Key 有几条已知晓但未解除的风险提醒（Key 卡上显示灰色「风险」） */
  acknowledgedRiskCounts?: ReadonlyMap<number, number>;
  /** 紧凑列表（一行一把） */
  dense?: boolean;
  /** 正在搜索 / 筛选：工作台托管的 Key 默认展开（仍可手动收起）；一把都没有时显示「清除筛选」 */
  filtering?: boolean;
  onClearFilters?: () => void;
  /** 测试连接 */
  testStateOf?: (id: number) => KeyTestState;
  accountBalance?: number;
  selecting?: boolean;
  selectedIds?: ReadonlySet<number>;
}

/**
 * 有 Key 时的页面主体：一张张 Key（或紧凑的一行行）、折叠的工作台托管 Key，最后是虚线的「再加一张 Key」。
 * 筛选后一把都没有时换成「没有符合条件的 Key」和「清除筛选」。
 */
export function KeyList({
  keys,
  groups,
  groupRates,
  usageById,
  concurrencyById,
  queuePolicy,
  queuePolicyLoading,
  queuePolicyError,
  toolKeys,
  applying,
  compact,
  canCreate,
  onCreate,
  onUseFor,
  onDelete,
  onEdit,
  onShowUsage,
  onShowPrices,
  onToggleStatus,
  togglingId,
  riskCounts,
  acknowledgedRiskCounts,
  dense = false,
  filtering = false,
  onClearFilters,
  testStateOf,
  accountBalance,
  onTest,
  onDismissTest,
  onTestRepair,
  onUseElsewhere,
  onRecover,
  onResetUsage,
  selecting = false,
  selectedIds,
  onToggleSelect,
}: KeyListProps) {
  const { t } = useTranslation();
  const [managedExpanded, setManagedExpanded] = useState(false);
  const [managedCollapsedWhileFiltering, setManagedCollapsedWhileFiltering] =
    useState(false);
  useEffect(() => {
    if (!filtering) setManagedCollapsedWhileFiltering(false);
  }, [filtering]);
  const { open: openStudio, isOpening } = useOpenStudio();
  const { regular, managed } = useMemo(
    () => splitStudioManagedKeys(keys),
    [keys],
  );
  const groupsById = useMemo(
    () => new Map(groups.map((group) => [group.id, group])),
    [groups],
  );
  const inUseByKey = useMemo(() => buildToolKeysIndex(toolKeys), [toolKeys]);
  const renderNow = useMemo(() => Date.now(), [keys]);

  const handlersRef = useRef<KeyListHandlers>({
    onUseFor,
    onDelete,
    onEdit,
    onShowUsage,
    onShowPrices,
    onToggleStatus,
    onTest,
    onDismissTest,
    onTestRepair,
    onUseElsewhere,
    onRecover,
    onResetUsage,
    onToggleSelect,
  });
  handlersRef.current = {
    onUseFor,
    onDelete,
    onEdit,
    onShowUsage,
    onShowPrices,
    onToggleStatus,
    onTest,
    onDismissTest,
    onTestRepair,
    onUseElsewhere,
    onRecover,
    onResetUsage,
    onToggleSelect,
  };

  const hasShowPrices = Boolean(onShowPrices);
  const hasTest = Boolean(onTest);
  const hasDismissTest = Boolean(onDismissTest);
  const hasTestRepair = Boolean(onTestRepair);
  const hasUseElsewhere = Boolean(onUseElsewhere);
  const hasRecover = Boolean(onRecover);
  const hasResetUsage = Boolean(onResetUsage);
  const hasToggleSelect = Boolean(onToggleSelect);

  const renderRow = (key: RelayApiKey, allowSelect: boolean) => (
    <KeyListItem
      key={key.id}
      dense={dense}
      apiKey={key}
      groups={groups}
      groupsById={groupsById}
      groupRates={groupRates}
      usage={usageById.get(key.id)}
      concurrency={concurrencyById?.get(key.id)}
      queuePolicy={queuePolicy}
      queuePolicyLoading={queuePolicyLoading}
      queuePolicyError={queuePolicyError}
      inUseBy={inUseByKey.get(key.key.trim()) ?? EMPTY_APPS}
      applying={applying?.id === key.id ? applying.app : null}
      applyLocked={applying !== null && applying.id !== key.id}
      compact={compact}
      toggling={togglingId === key.id}
      riskCount={riskCounts?.get(key.id) ?? 0}
      acknowledgedRiskCount={
        acknowledgedRiskCounts
          ? (acknowledgedRiskCounts.get(key.id) ?? 0)
          : undefined
      }
      now={renderNow}
      testState={testStateOf?.(key.id)}
      accountBalance={accountBalance}
      canSelect={allowSelect && selecting && hasToggleSelect}
      selected={selectedIds?.has(key.id) ?? false}
      handlersRef={handlersRef}
      hasShowPrices={hasShowPrices}
      hasTest={hasTest}
      hasDismissTest={hasDismissTest}
      hasTestRepair={hasTestRepair}
      hasUseElsewhere={hasUseElsewhere}
      hasRecover={hasRecover}
      hasResetUsage={hasResetUsage}
    />
  );
  const gapClass = dense ? "gap-2" : "gap-3";
  // 筛选时托管的 Key 默认展开方便看到匹配项，同时允许用户手动收起
  const showManaged = filtering
    ? !managedCollapsedWhileFiltering
    : managedExpanded;
  const toggleManaged = () => {
    if (filtering) {
      setManagedCollapsedWhileFiltering((v) => !v);
    } else {
      setManagedExpanded((v) => !v);
    }
  };

  if (keys.length === 0 && filtering) {
    return <NoMatchingKeys onClear={onClearFilters} />;
  }

  return (
    <>
      {regular.length > 0 && (
        <div className={cn("flex flex-col", gapClass)}>
          {regular.map((key) => renderRow(key, true))}
        </div>
      )}
      {managed.length > 0 && (
        <div
          data-testid="lk-studio-managed-keys"
          className={cn(
            "rounded-[22px] border border-[var(--lk-line)] bg-[var(--lk-page)] p-3.5",
            regular.length > 0 && "mt-4",
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={showManaged}
              onClick={toggleManaged}
              className="inline-flex items-center gap-1.5 text-[13.5px] font-bold text-[var(--lk-ink-2)] hover:text-[var(--lk-ink-1)]"
            >
              {showManaged ? (
                <ChevronDown className="h-4 w-4 shrink-0" />
              ) : (
                <ChevronRight className="h-4 w-4 shrink-0" />
              )}
              <span>
                {t("luchikey.studio.managedGroupTitle", { n: managed.length })}
              </span>
            </button>
            <PillButton
              size="sm"
              variant="ghost"
              icon={Sparkles}
              loading={isOpening("image")}
              disabled={isOpening("image")}
              onClick={() => void openStudio("image")}
            >
              {t("luchikey.studio.imageTitle")}
            </PillButton>
          </div>
          <p className="m-0 mt-1 ps-[22px] text-[12px] text-[var(--lk-ink-3)]">
            {t("luchikey.studio.managedGroupHint")}
            {selecting ? ` · ${t("luchikey.keyTools.bulk.managedNote")}` : ""}
          </p>
          {showManaged && (
            <div className={cn("mt-3 flex flex-col", gapClass)}>
              {managed.map((key) => renderRow(key, false))}
            </div>
          )}
        </div>
      )}
      <DashedAddRow
        className="mt-3"
        label={t("luchikey.keys.addAnother")}
        hint={t("luchikey.keys.addAnotherHint")}
        disabled={!canCreate}
        onClick={onCreate}
      />
    </>
  );
}

/** 稳定每行的回调引用与 selection 对象，让 React.memo(KeyRow / KeyDenseRow) 只重绘真正变化的行 */
function KeyListItem({
  dense,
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
  applyLocked,
  compact,
  toggling,
  riskCount,
  acknowledgedRiskCount,
  now,
  testState,
  accountBalance,
  canSelect,
  selected,
  handlersRef,
  hasShowPrices,
  hasTest,
  hasDismissTest,
  hasTestRepair,
  hasUseElsewhere,
  hasRecover,
  hasResetUsage,
}: {
  dense: boolean;
  apiKey: RelayApiKey;
  groups: RelayGroup[];
  groupsById: ReadonlyMap<number, RelayGroup>;
  groupRates?: RelayGroupRates;
  usage: RelayKeyUsage | undefined;
  concurrency?: KeyConcurrencyItem;
  queuePolicy?: KeyQueuePolicy;
  queuePolicyLoading?: boolean;
  queuePolicyError?: boolean;
  inUseBy: RelayAppId[];
  applying: RelayAppId | null;
  applyLocked: boolean;
  compact: boolean;
  toggling: boolean;
  riskCount: number;
  acknowledgedRiskCount?: number;
  now: number;
  testState?: KeyTestState;
  accountBalance?: number;
  canSelect: boolean;
  selected: boolean;
  handlersRef: MutableRefObject<KeyListHandlers>;
  hasShowPrices: boolean;
  hasTest: boolean;
  hasDismissTest: boolean;
  hasTestRepair: boolean;
  hasUseElsewhere: boolean;
  hasRecover: boolean;
  hasResetUsage: boolean;
}) {
  const apiKeyRef = useRef(apiKey);
  apiKeyRef.current = apiKey;

  const handleUseFor = useCallback(
    (app: RelayAppId) => handlersRef.current.onUseFor(apiKeyRef.current, app),
    [handlersRef],
  );
  const handleDelete = useCallback(
    () => handlersRef.current.onDelete(apiKeyRef.current),
    [handlersRef],
  );
  const handleEdit = useCallback(
    () => handlersRef.current.onEdit(apiKeyRef.current),
    [handlersRef],
  );
  const handleShowUsage = useCallback(
    () => handlersRef.current.onShowUsage(apiKeyRef.current),
    [handlersRef],
  );
  const handleToggleStatus = useCallback(
    () => handlersRef.current.onToggleStatus(apiKeyRef.current),
    [handlersRef],
  );
  const handleShowPrices = useMemo(
    () =>
      hasShowPrices
        ? () => handlersRef.current.onShowPrices?.(apiKeyRef.current)
        : undefined,
    [hasShowPrices, handlersRef],
  );
  const handleTest = useMemo(
    () =>
      hasTest
        ? () => handlersRef.current.onTest?.(apiKeyRef.current)
        : undefined,
    [hasTest, handlersRef],
  );
  const handleDismissTest = useMemo(
    () =>
      hasDismissTest
        ? () => handlersRef.current.onDismissTest?.(apiKeyRef.current)
        : undefined,
    [hasDismissTest, handlersRef],
  );
  const handleTestRepair = useMemo(
    () =>
      hasTestRepair
        ? (action: KeyTestRepairAction) =>
            handlersRef.current.onTestRepair?.(apiKeyRef.current, action)
        : undefined,
    [hasTestRepair, handlersRef],
  );
  const handleUseElsewhere = useMemo(
    () =>
      hasUseElsewhere
        ? () => handlersRef.current.onUseElsewhere?.(apiKeyRef.current)
        : undefined,
    [hasUseElsewhere, handlersRef],
  );
  const handleRecover = useMemo(
    () =>
      hasRecover
        ? (field: EditKeyFocusField) =>
            handlersRef.current.onRecover?.(apiKeyRef.current, field)
        : undefined,
    [hasRecover, handlersRef],
  );
  const handleResetUsage = useMemo(
    () =>
      hasResetUsage
        ? (kind: ResetUsageKind) =>
            handlersRef.current.onResetUsage?.(apiKeyRef.current, kind)
        : undefined,
    [hasResetUsage, handlersRef],
  );
  const handleToggleSelect = useCallback(
    () => handlersRef.current.onToggleSelect?.(apiKeyRef.current),
    [handlersRef],
  );
  const selection = useMemo(
    () =>
      canSelect
        ? { checked: selected, onToggle: handleToggleSelect }
        : undefined,
    [canSelect, selected, handleToggleSelect],
  );

  const Row = dense ? KeyDenseRow : KeyRow;
  return (
    <Row
      apiKey={apiKey}
      groups={groups}
      groupsById={groupsById}
      groupRates={groupRates}
      usage={usage}
      concurrency={concurrency}
      queuePolicy={queuePolicy}
      queuePolicyLoading={queuePolicyLoading}
      queuePolicyError={queuePolicyError}
      inUseBy={inUseBy}
      applying={applying}
      applyLocked={applyLocked}
      compact={compact}
      onUseFor={handleUseFor}
      onDelete={handleDelete}
      onEdit={handleEdit}
      onShowUsage={handleShowUsage}
      onShowPrices={handleShowPrices}
      onToggleStatus={handleToggleStatus}
      toggling={toggling}
      riskCount={riskCount}
      acknowledgedRiskCount={acknowledgedRiskCount}
      now={now}
      testState={testState}
      accountBalance={accountBalance}
      onTest={handleTest}
      onDismissTest={handleDismissTest}
      onTestRepair={handleTestRepair}
      onUseElsewhere={handleUseElsewhere}
      onRecover={handleRecover}
      onResetUsage={handleResetUsage}
      selection={selection}
    />
  );
}

/** 筛选后一把都没有：说一句，给「清除筛选」 */
function NoMatchingKeys({ onClear }: { onClear?: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="lk-row flex flex-col items-center gap-2 px-6 py-8 text-center"
    >
      <RoundBadge tone="light" size={44} icon={SearchX} />
      <p className="m-0 text-[15px] font-bold text-[var(--lk-ink-1)]">
        {t("luchikey.keyTools.noMatch")}
      </p>
      <p className="m-0 text-[13px] text-[var(--lk-ink-3)]">
        {t("luchikey.keyTools.noMatchHint")}
      </p>
      {onClear && (
        <PillButton variant="outline" size="sm" onClick={onClear}>
          {t("luchikey.keyTools.clearFilters")}
        </PillButton>
      )}
    </div>
  );
}
