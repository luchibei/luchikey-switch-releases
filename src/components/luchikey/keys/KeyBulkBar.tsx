import { useTranslation } from "react-i18next";
import { Pencil, Power, PowerOff, Trash2, X } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";

interface KeyBulkBarProps {
  count: number;
  busy?: boolean;
  onEnable: () => void;
  onDisable: () => void;
  onBulkEdit: () => void;
  onDelete: () => void;
  onCancel: () => void;
}

export function KeyBulkBar({
  count,
  busy = false,
  onEnable,
  onDisable,
  onBulkEdit,
  onDelete,
  onCancel,
}: KeyBulkBarProps) {
  const { t } = useTranslation();
  if (count <= 0) return null;

  return (
    <div
      data-testid="lk-key-bulk-bar"
      className="lk-panel sticky bottom-3 z-20 mt-4 flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 shadow-[var(--lk-shadow-raised)] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 motion-safe:duration-150"
    >
      <span className="lk-num text-[13.5px] font-bold text-[var(--lk-ink-1)]">
        {t("luchikey.keyTools.bulk.selectedCount", { count })}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <PillButton
          type="button"
          variant="soft"
          size="sm"
          icon={Power}
          disabled={busy}
          onClick={onEnable}
        >
          {t("luchikey.keyTools.bulk.enable")}
        </PillButton>
        <PillButton
          type="button"
          variant="soft"
          size="sm"
          icon={PowerOff}
          disabled={busy}
          onClick={onDisable}
        >
          {t("luchikey.keyTools.bulk.disable")}
        </PillButton>
        <PillButton
          type="button"
          variant="outline"
          size="sm"
          icon={Pencil}
          disabled={busy}
          onClick={onBulkEdit}
        >
          {t("luchikey.keyTools.bulk.edit")}
        </PillButton>
        <PillButton
          type="button"
          variant="danger"
          size="sm"
          icon={Trash2}
          disabled={busy}
          onClick={onDelete}
        >
          {t("luchikey.keyTools.bulk.delete")}
        </PillButton>
        <PillButton
          type="button"
          variant="muted"
          size="sm"
          icon={X}
          disabled={busy}
          onClick={onCancel}
        >
          {t("luchikey.keyTools.bulk.cancel")}
        </PillButton>
      </div>
    </div>
  );
}
