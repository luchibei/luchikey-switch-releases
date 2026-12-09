import { useMemo, useState } from "react";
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
import type { KeyTestState } from "./keyTestModel";
import type { ApplyingKey } from "./useApplyKeyTo";
import type { ResetUsageKind } from "./useResetKeyUsage";
import { buildToolKeysIndex, type ToolKeyState } from "./useToolKeys";

const EMPTY_APPS: RelayAppId[] = [];

interface KeyListProps {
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
  onUseFor: (key: RelayApiKey, app: RelayAppId) => void;
  onDelete: (key: RelayApiKey) => void;
  onEdit: (key: RelayApiKey) => void;
  onShowUsage: (key: RelayApiKey) => void;
  onShowPrices?: (key: RelayApiKey) => void;
  onToggleStatus: (key: RelayApiKey) => void;
  /** 正在启用 / 停用的那把 Key */
  togglingId: number | null;
  /** 每把 Key 有几条没知晓的风险提醒（Key 卡上显示「风险」） */
  riskCounts?: ReadonlyMap<number, number>;
  /** 每把 Key 有几条已知晓但未解除的风险提醒（Key 卡上显示灰色「风险」） */
  acknowledgedRiskCounts?: ReadonlyMap<number, number>;
  /** 紧凑列表（一行一把） */
  dense?: boolean;
  /** 正在搜索 / 筛选：工作台托管的 Key 直接展开；一把都没有时显示「清除筛选」 */
  filtering?: boolean;
  onClearFilters?: () => void;
  /** 测试连接 */
  testStateOf?: (id: number) => KeyTestState;
  onTest?: (key: RelayApiKey) => void;
  onDismissTest?: (key: RelayApiKey) => void;
  /** 在其他软件中使用 */
  onUseElsewhere?: (key: RelayApiKey) => void;
  /** 一键补救：打开编辑并聚焦额度 / 到期日 */
  onRecover?: (key: RelayApiKey, field: EditKeyFocusField) => void;
  onResetUsage?: (key: RelayApiKey, kind: ResetUsageKind) => void;
  selecting?: boolean;
  selectedIds?: ReadonlySet<number>;
  onToggleSelect?: (key: RelayApiKey) => void;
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
  onTest,
  onDismissTest,
  onUseElsewhere,
  onRecover,
  onResetUsage,
  selecting = false,
  selectedIds,
  onToggleSelect,
}: KeyListProps) {
  const { t } = useTranslation();
  const [managedExpanded, setManagedExpanded] = useState(false);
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
  const renderNow = Date.now();

  const Row = dense ? KeyDenseRow : KeyRow;
  const renderRow = (key: RelayApiKey, allowSelect: boolean) => (
    <Row
      key={key.id}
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
      onUseFor={(app) => onUseFor(key, app)}
      onDelete={() => onDelete(key)}
      onEdit={() => onEdit(key)}
      onShowUsage={() => onShowUsage(key)}
      onShowPrices={onShowPrices ? () => onShowPrices(key) : undefined}
      onToggleStatus={() => onToggleStatus(key)}
      toggling={togglingId === key.id}
      riskCount={riskCounts?.get(key.id) ?? 0}
      acknowledgedRiskCount={
        acknowledgedRiskCounts
          ? (acknowledgedRiskCounts.get(key.id) ?? 0)
          : undefined
      }
      now={renderNow}
      testState={testStateOf?.(key.id)}
      onTest={onTest ? () => onTest(key) : undefined}
      onDismissTest={onDismissTest ? () => onDismissTest(key) : undefined}
      onUseElsewhere={onUseElsewhere ? () => onUseElsewhere(key) : undefined}
      onRecover={onRecover ? (field) => onRecover(key, field) : undefined}
      onResetUsage={
        onResetUsage ? (kind) => onResetUsage(key, kind) : undefined
      }
      selection={
        allowSelect && selecting && onToggleSelect
          ? {
              checked: selectedIds?.has(key.id) ?? false,
              onToggle: () => onToggleSelect(key),
            }
          : undefined
      }
    />
  );
  const gapClass = dense ? "gap-2" : "gap-3";
  // 筛选时托管的 Key 也是结果：直接展开，不用再点一下
  const showManaged = managedExpanded || filtering;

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
              onClick={() => setManagedExpanded((v) => !v)}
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
