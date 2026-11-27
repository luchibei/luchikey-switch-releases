import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PillButton } from "@/components/luchikey/kit";
import { cn } from "@/lib/utils";
import type {
  RelayAgreementDocument,
  RelayLoginAgreement,
} from "@/lib/api/relayAccount";

/** 同意过哪一版协议（和网页版一样按 revision 记；协议更新后要重新勾选） */
const AGREEMENT_STORAGE_KEY = "luchikey-login-agreement";

export function readAgreedRevision(): string | null {
  try {
    return localStorage.getItem(AGREEMENT_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function storeAgreedRevision(revision: string) {
  try {
    localStorage.setItem(AGREEMENT_STORAGE_KEY, revision);
  } catch {
    // 存不了：下次登录再勾一次
  }
}

interface AgreementFieldProps {
  agreement: RelayLoginAgreement;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}

/** 「我已阅读并同意《服务条款》、《隐私政策》……」：点标题看全文（纯文本，不渲染 HTML）。 */
export function AgreementField({
  agreement,
  checked,
  onCheckedChange,
  disabled = false,
}: AgreementFieldProps) {
  const { t } = useTranslation();
  const [reading, setReading] = useState<RelayAgreementDocument | null>(null);

  return (
    <div className="flex items-start gap-2.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
      {/* 勾选框只有 16px：垫一块透明的 36px 标签在它下面，点周围也能勾上 */}
      <span className="relative flex shrink-0">
        <label
          htmlFor="lk-login-agreement"
          aria-hidden="true"
          className={cn(
            "absolute -inset-2.5 rounded-full",
            disabled ? "cursor-not-allowed" : "cursor-pointer",
          )}
        />
        <Checkbox
          id="lk-login-agreement"
          className="relative mt-px"
          checked={checked}
          disabled={disabled}
          onCheckedChange={(value) => onCheckedChange(value === true)}
        />
      </span>
      <div className="min-w-0">
        <label
          htmlFor="lk-login-agreement"
          className={cn(
            disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
          )}
        >
          {t("luchikey.login.agreePrefix")}{" "}
        </label>
        {agreement.documents.map((doc, index) => (
          <Fragment key={doc.id || doc.title}>
            {index > 0 && t("luchikey.login.agreeSeparator")}
            <button
              type="button"
              disabled={disabled}
              className="rounded-[6px] font-semibold text-[var(--lk-link)] hover:text-[var(--lk-link-hover)] hover:underline disabled:cursor-not-allowed disabled:opacity-50 disabled:no-underline"
              onClick={() => setReading(doc)}
            >
              {t("luchikey.login.agreementTitle", { title: doc.title })}
            </button>
          </Fragment>
        ))}
      </div>

      <Dialog
        open={reading !== null}
        onOpenChange={(open) => !open && setReading(null)}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-[18px] font-extrabold leading-6 text-[var(--lk-ink-1)]">
              {reading?.title}
            </DialogTitle>
            {agreement.updatedAt && (
              <DialogDescription className="text-[12.5px] text-[var(--lk-ink-3)]">
                {t("luchikey.login.agreementUpdated", {
                  date: agreement.updatedAt,
                })}
              </DialogDescription>
            )}
          </DialogHeader>
          <div className="max-h-[55vh] overflow-y-auto whitespace-pre-wrap break-words px-6 py-2 text-[13.5px] leading-[22px] text-[var(--lk-ink-2)]">
            {reading?.contentMd}
          </div>
          <DialogFooter>
            <PillButton variant="outline" onClick={() => setReading(null)}>
              {t("luchikey.login.agreementClose")}
            </PillButton>
            <PillButton
              disabled={disabled}
              onClick={() => {
                onCheckedChange(true);
                setReading(null);
              }}
            >
              {t("luchikey.login.agreementAccept")}
            </PillButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** 协议还在加载时占位 */
export function AgreementLoading() {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
      <Loader2
        className="lk-icon h-3.5 w-3.5 motion-safe:animate-spin"
        aria-hidden="true"
      />
      {t("luchikey.login.agreePrefix")}…
    </div>
  );
}

/** 协议没加载出来：点一下重新取（文字可能很长，用能换行的按钮，不用胶囊） */
export function AgreementLoadFailed({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="-my-1.5 flex min-h-9 items-center gap-2 self-start rounded-[10px] py-1.5 text-start text-[12.5px] font-semibold leading-[18px] text-[var(--lk-danger-fg)] hover:underline"
      onClick={onRetry}
    >
      <RefreshCw className="lk-icon h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {t("luchikey.login.agreementLoadFailed")}
    </button>
  );
}
