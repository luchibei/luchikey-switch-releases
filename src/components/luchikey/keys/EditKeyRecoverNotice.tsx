import { useTranslation } from "react-i18next";
import { TriangleAlert } from "lucide-react";

export function EditKeyRecoverNotice({
  status,
}: {
  status: "quota_exhausted" | "expired" | "inactive_expired";
}) {
  const { t } = useTranslation();
  return (
    <p
      role="status"
      className="m-0 flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2.5 text-[12.5px] font-medium leading-[18px] text-[var(--lk-status-warn-fg)]"
    >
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
  );
}
