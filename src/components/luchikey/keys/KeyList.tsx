import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, LockKeyhole, Sparkles } from "lucide-react";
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
import { useOpenStudio } from "../studio/useOpenStudio";
import { KeyRow } from "./KeyRow";
import type { ApplyingKey } from "./useApplyKeyTo";
import { toolsUsingKey, type ToolKeyState } from "./useToolKeys";

interface KeyListProps {
  keys: readonly RelayApiKey[];
  groups: RelayGroup[];
  groupRates?: RelayGroupRates;
  usageById: ReadonlyMap<number, RelayKeyUsage>;
  concurrencyById?: ReadonlyMap<number, KeyConcurrencyItem>;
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
}

/** 有 Key 时的页面主体：一句安全说明、一张张 Key、折叠的工作台托管 Key，最后是虚线的「再加一张 Key」。 */
export function KeyList({
  keys,
  groups,
  groupRates,
  usageById,
  concurrencyById,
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
}: KeyListProps) {
  const { t } = useTranslation();
  const [managedExpanded, setManagedExpanded] = useState(false);
  const { open: openStudio, isOpening } = useOpenStudio();
  const { regular, managed } = splitStudioManagedKeys(keys);

  const renderRow = (key: RelayApiKey) => (
    <KeyRow
      key={key.id}
      apiKey={key}
      groups={groups}
      groupRates={groupRates}
      usage={usageById.get(key.id)}
      concurrency={concurrencyById?.get(key.id)}
      inUseBy={toolsUsingKey(toolKeys, key.key)}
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
    />
  );

  return (
    <>
      <KeysNotice />
      <div className="mt-4 flex flex-col gap-3">{regular.map(renderRow)}</div>
      {managed.length > 0 && (
        <div
          data-testid="lk-studio-managed-keys"
          className="mt-4 rounded-[22px] border border-[var(--lk-line)] bg-[var(--lk-page)] p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={managedExpanded}
              onClick={() => setManagedExpanded((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[13.5px] font-bold text-[var(--lk-ink-2)] hover:text-[var(--lk-ink-1)]"
            >
              {managedExpanded ? (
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
          </p>
          {managedExpanded && (
            <div className="mt-3 flex flex-col gap-3">
              {managed.map(renderRow)}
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

/** 「Key 只在这台电脑上用于配置工具……」：白圆里一把锁 + 一句话 */
function KeysNotice() {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-3 rounded-[18px] bg-[var(--lk-notice-bg)] py-[9px] pe-4 ps-[9px]">
      <RoundBadge
        tone="light"
        size={28}
        icon={LockKeyhole}
        className="h-[30px] w-[30px]"
      />
      <p className="m-0 min-w-0 text-[13px] leading-5 text-[var(--lk-ink-2)]">
        {t("luchikey.keys.subtitle")}
      </p>
    </div>
  );
}
