import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
    <div className="flex items-start gap-2 text-caption text-fg-2">
      <Checkbox
        id="lk-login-agreement"
        className="mt-0.5"
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      <div className="min-w-0 leading-[18px]">
        <label htmlFor="lk-login-agreement" className="cursor-pointer">
          {t("luchikey.login.agreePrefix")}{" "}
        </label>
        {agreement.documents.map((doc, index) => (
          <Fragment key={doc.id || doc.title}>
            {index > 0 && t("luchikey.login.agreeSeparator")}
            <button
              type="button"
              className="text-action-text hover:underline"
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
            <DialogTitle>{reading?.title}</DialogTitle>
            {agreement.updatedAt && (
              <DialogDescription>
                {t("luchikey.login.agreementUpdated", {
                  date: agreement.updatedAt,
                })}
              </DialogDescription>
            )}
          </DialogHeader>
          <div className="max-h-[55vh] overflow-y-auto whitespace-pre-wrap break-words px-6 py-2 text-body text-fg-2">
            {reading?.contentMd}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReading(null)}>
              {t("luchikey.login.agreementClose")}
            </Button>
            <Button
              onClick={() => {
                onCheckedChange(true);
                setReading(null);
              }}
            >
              {t("luchikey.login.agreementAccept")}
            </Button>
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
    <div className="flex items-center gap-2 text-caption text-fg-3">
      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
      {t("luchikey.login.agreePrefix")}…
    </div>
  );
}
