import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { formatUsd } from "@/lib/luchikey/format";
import {
  formatUsdPrecise,
  keyLimitEntries,
  type KeyLimitKind,
} from "./keyRowModel";
import { useResetKeyUsage, type ResetUsageTarget } from "./useResetKeyUsage";

const LABEL_KEYS: Record<KeyLimitKind, string> = {
  fiveHour: "luchikey.keys.limit5hLabel",
  daily: "luchikey.keys.limit1dLabel",
  weekly: "luchikey.keys.limit7dLabel",
  quota: "luchikey.keys.quotaLabel",
};

interface ResetKeyUsageDialogProps {
  target: ResetUsageTarget | null;
  onClose: () => void;
}

export function ResetKeyUsageDialog({
  target,
  onClose,
}: ResetKeyUsageDialogProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { busy, error, resetError, confirmReset } = useResetKeyUsage(onClose);

  useEffect(() => {
    resetError();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 打开/切换目标时清掉上次错误
  }, [target?.apiKey.id, target?.kind]);

  const isQuota = target?.kind === "quota";
  const rateEntries = target
    ? keyLimitEntries(target.apiKey).filter((entry) => entry.kind !== "quota")
    : [];

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        className={NARROW_DIALOG_CLASS}
        data-testid="lk-reset-key-usage-dialog"
      >
        {target && (
          <>
            <DialogHeading
              icon={RotateCcw}
              tone="amber"
              title={t(
                isQuota
                  ? "luchikey.keyTools.reset.quotaTitle"
                  : "luchikey.keyTools.reset.rateTitle",
                { name: target.apiKey.name },
              )}
              description=""
            />
            <div className="flex flex-col gap-2.5 px-7 py-2 text-[13.5px] leading-5 text-[var(--lk-ink-2)]">
              {isQuota ? (
                <>
                  <p className="m-0">
                    {t("luchikey.keyTools.reset.quotaBody", {
                      used: formatUsdPrecise(target.apiKey.quotaUsed, locale),
                      limit: formatUsd(target.apiKey.quota, locale),
                    })}
                  </p>
                  {target.apiKey.status === "quota_exhausted" && (
                    <p className="m-0 font-medium text-[var(--lk-ink-1)]">
                      {t("luchikey.keyTools.reset.quotaRecoverHint")}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <p className="m-0">{t("luchikey.keyTools.reset.rateBody")}</p>
                  {rateEntries.length > 0 && (
                    <ul className="m-0 flex list-none flex-col gap-1 rounded-[12px] bg-[var(--lk-fill)] px-3 py-2 text-[12.5px]">
                      {rateEntries.map((entry) => (
                        <li
                          key={entry.kind}
                          className="lk-num flex justify-between gap-2"
                        >
                          <span className="text-[var(--lk-ink-3)]">
                            {t(LABEL_KEYS[entry.kind])}
                          </span>
                          <span className="font-bold text-[var(--lk-ink-1)]">
                            {formatUsd(entry.used, locale)} /{" "}
                            {formatUsd(entry.limit, locale)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
              {error && <FormErrorAlert>{error}</FormErrorAlert>}
            </div>
            <DialogActions>
              <PillButton variant="muted" disabled={busy} onClick={onClose}>
                {t("luchikey.keyTools.reset.cancel")}
              </PillButton>
              <PillButton
                loading={busy}
                onClick={() => void confirmReset(target)}
              >
                {busy
                  ? t("luchikey.keyTools.reset.confirming")
                  : t("luchikey.keyTools.reset.confirm")}
              </PillButton>
            </DialogActions>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
