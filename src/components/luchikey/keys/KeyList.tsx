import { useTranslation } from "react-i18next";
import { LockKeyhole } from "lucide-react";
import { DashedAddRow, RoundBadge } from "@/components/luchikey/kit";
import type {
  RelayApiKey,
  RelayGroup,
  RelayKeyUsage,
} from "@/lib/api/relayAccount";
import type { RelayAppId } from "@/config/edition";
import { KeyRow } from "./KeyRow";
import type { ApplyingKey } from "./useApplyKeyTo";
import { toolsUsingKey, type ToolKeyState } from "./useToolKeys";

interface KeyListProps {
  keys: readonly RelayApiKey[];
  groups: RelayGroup[];
  usageById: ReadonlyMap<number, RelayKeyUsage>;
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
  onToggleStatus: (key: RelayApiKey) => void;
  /** 正在启用 / 停用的那把 Key */
  togglingId: number | null;
  /** 每把 Key 有几条没知晓的风险提醒（Key 卡上显示「风险」） */
  riskCounts?: ReadonlyMap<number, number>;
}

/** 有 Key 时的页面主体：一句安全说明、一张张 Key、最后是虚线的「再加一张 Key」。 */
export function KeyList({
  keys,
  groups,
  usageById,
  toolKeys,
  applying,
  compact,
  canCreate,
  onCreate,
  onUseFor,
  onDelete,
  onEdit,
  onShowUsage,
  onToggleStatus,
  togglingId,
  riskCounts,
}: KeyListProps) {
  const { t } = useTranslation();
  return (
    <>
      <KeysNotice />
      <div className="mt-4 flex flex-col gap-3">
        {keys.map((key) => (
          <KeyRow
            key={key.id}
            apiKey={key}
            groups={groups}
            usage={usageById.get(key.id)}
            inUseBy={toolsUsingKey(toolKeys, key.key)}
            applying={applying?.id === key.id ? applying.app : null}
            applyLocked={applying !== null && applying.id !== key.id}
            compact={compact}
            onUseFor={(app) => onUseFor(key, app)}
            onDelete={() => onDelete(key)}
            onEdit={() => onEdit(key)}
            onShowUsage={() => onShowUsage(key)}
            onToggleStatus={() => onToggleStatus(key)}
            toggling={togglingId === key.id}
            riskCount={riskCounts?.get(key.id) ?? 0}
          />
        ))}
      </div>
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
