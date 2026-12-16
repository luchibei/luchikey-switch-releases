import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronRight, FileText } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  IconCircleButton,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { RelayAgreementDocument } from "@/lib/api/relayAccount";
import { useLoginAgreement } from "../account/queries";
import { AgreementDocumentBody } from "./AgreementDocumentBody";
import { AgreementLoadFailed, AgreementLoading } from "./AgreementField";
import { localizeAgreementTitle } from "./agreementTitle";

interface AgreementDocumentsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 设置 › 关于 的「用户协议与隐私」全文查看弹窗（只在打开时挂载内部查询） */
export function AgreementDocumentsDialog({
  open,
  onOpenChange,
}: AgreementDocumentsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <AgreementDocumentsContent onClose={() => onOpenChange(false)} />
      )}
    </Dialog>
  );
}

function AgreementDocumentsContent({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const query = useLoginAgreement(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const lastSelectedIdRef = useRef<string | null>(null);

  const agreement = query.data;
  const docs = agreement?.documents ?? [];
  const onlyOne = docs.length === 1;
  const activeDoc: RelayAgreementDocument | null = onlyOne
    ? docs[0]
    : (docs.find((d) => (d.id || d.title) === selectedId) ?? null);

  useEffect(() => {
    if (!onlyOne && activeDoc) {
      lastSelectedIdRef.current = activeDoc.id || activeDoc.title;
      backButtonRef.current?.focus();
    }
  }, [onlyOne, activeDoc]);

  const handleBack = () => {
    const returnKey = lastSelectedIdRef.current;
    setSelectedId(null);
    window.requestAnimationFrame(() => {
      if (returnKey) rowRefs.current.get(returnKey)?.focus();
    });
  };

  const description = agreement?.updatedAt
    ? t("luchikey.login.agreementUpdated", { date: agreement.updatedAt })
    : t("luchikey.auth.legal.subtitle");

  return (
    <DialogContent className="max-w-2xl">
      <DialogHeading
        icon={FileText}
        tone="blue"
        title={t("luchikey.auth.legal.title")}
        description={description}
      />
      {query.isPending ? (
        <div className="px-6 py-4">
          <AgreementLoading />
        </div>
      ) : query.isError ? (
        <div className="px-6 py-4">
          <AgreementLoadFailed onRetry={() => void query.refetch()} />
        </div>
      ) : !agreement?.enabled || docs.length === 0 ? (
        <p className="m-0 px-6 py-4 text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.auth.legal.empty")}
        </p>
      ) : activeDoc ? (
        <div>
          {!onlyOne && (
            <div className="flex items-center gap-2 border-b border-[var(--lk-line)] px-6 pb-2.5">
              <IconCircleButton
                ref={backButtonRef}
                aria-label={t("luchikey.auth.legal.back")}
                title={t("luchikey.auth.legal.back")}
                icon={ArrowLeft}
                size={32}
                variant="ghost"
                onClick={handleBack}
              />
              <h3 className="m-0 min-w-0 flex-1 truncate text-[15px] font-bold text-[var(--lk-ink-1)]">
                {localizeAgreementTitle(activeDoc, locale)}
              </h3>
            </div>
          )}
          <AgreementDocumentBody
            document={activeDoc}
            title={localizeAgreementTitle(activeDoc, locale)}
          />
        </div>
      ) : (
        <ul className="m-0 list-none divide-y divide-[var(--lk-line)] px-6 py-1">
          {docs.map((doc) => {
            const key = doc.id || doc.title;
            const label = localizeAgreementTitle(doc, locale);
            return (
              <li key={key}>
                <button
                  ref={(el) => {
                    rowRefs.current.set(key, el);
                  }}
                  type="button"
                  onClick={() => setSelectedId(key)}
                  className="flex h-12 w-full items-center justify-between gap-2 rounded-[10px] px-2 text-start text-[14px] font-semibold text-[var(--lk-ink-1)] hover:bg-[var(--lk-fill)] motion-safe:transition-colors"
                >
                  <span className="min-w-0 truncate">{label}</span>
                  <ChevronRight
                    aria-hidden="true"
                    className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-3)]"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <DialogActions>
        <PillButton variant="outline" onClick={onClose}>
          {t("luchikey.login.agreementClose")}
        </PillButton>
      </DialogActions>
    </DialogContent>
  );
}
