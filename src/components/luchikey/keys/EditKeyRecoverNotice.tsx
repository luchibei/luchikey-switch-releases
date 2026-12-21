import { useTranslation } from "react-i18next";
import { TriangleAlert } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";

export function EditKeyRecoverNotice({
  status,
  disabled = false,
  onExtend30d,
  onSetNever,
}: {
  status: "quota_exhausted" | "expired" | "inactive_expired";
  disabled?: boolean;
  onExtend30d?: () => void;
  onSetNever?: () => void;
}) {
  const { t } = useTranslation();
  const isExpired = status === "expired" || status === "inactive_expired";
  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2.5 text-[12.5px] font-medium leading-[18px] text-[var(--lk-status-warn-fg)]"
    >
      <p className="m-0 flex items-start gap-2">
        <TriangleAlert
          aria-hidden="true"
          className="lk-icon mt-px h-4 w-4 shrink-0"
        />
        <span className="min-w-0">
          {status === "quota_exhausted"
            ? t("luchikey.keyTools.recoverNotice.quotaExhausted")
            : status === "inactive_expired"
              ? t("luchikey.keyTools.recoverNotice.inactiveExpired", {
                  defaultValue:
                    "这把 Key 已停用且已过期。如需恢复使用，请延长到期时间并将状态切换为「启用」。",
                })
              : t("luchikey.keyTools.recoverNotice.expired")}
        </span>
      </p>
      {isExpired && (onExtend30d || onSetNever) && (
        <div className="flex flex-wrap items-center gap-2 ps-6">
          {onExtend30d && (
            <PillButton
              type="button"
              variant="white"
              size="sm"
              disabled={disabled}
              onClick={onExtend30d}
            >
              {t("luchikey.keyTools.recoverNotice.extend30d")}
            </PillButton>
          )}
          {onSetNever && (
            <PillButton
              type="button"
              variant="soft"
              size="sm"
              disabled={disabled}
              onClick={onSetNever}
            >
              {t("luchikey.keyTools.recoverNotice.setNever")}
            </PillButton>
          )}
        </div>
      )}
    </div>
  );
}
