import { Fragment, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DialogActions, PillButton } from "@/components/luchikey/kit";
import { cn } from "@/lib/utils";
import type {
  RelayAgreementDocument,
  RelayLoginAgreement,
} from "@/lib/api/relayAccount";
import { AgreementDocumentBody } from "./AgreementDocumentBody";
import { localizeAgreementTitle } from "./agreementTitle";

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
  attention?: number;
}

/** 「我已阅读并同意《服务条款》、《隐私政策》……」：点标题看全文（NoticeMarkdown 安全渲染）。 */
export function AgreementField({
  agreement,
  checked,
  onCheckedChange,
  disabled = false,
  attention = 0,
}: AgreementFieldProps) {
  const { t, i18n } = useTranslation();
  const checkboxId = useId();
  const locale = i18n.language;
  const [reading, setReading] = useState<RelayAgreementDocument | null>(null);
  const [flagged, setFlagged] = useState(false);
  const lastAttentionRef = useRef(attention);
  const rowRef = useRef<HTMLDivElement>(null);
  const checkboxRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (checked) {
      setFlagged(false);
      lastAttentionRef.current = attention;
      return;
    }
    if (attention > lastAttentionRef.current) {
      lastAttentionRef.current = attention;
      setFlagged(true);
      const reduce =
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ??
        false;
      rowRef.current?.scrollIntoView?.({
        block: "center",
        behavior: reduce ? "auto" : "smooth",
      });
      checkboxRef.current?.focus({ preventScroll: true });
    }
  }, [attention, checked]);

  const readingTitle = reading
    ? localizeAgreementTitle(reading, locale)
    : undefined;

  return (
    <div
      ref={rowRef}
      data-attention={flagged ? "true" : undefined}
      className={cn(
        "-mx-2 flex items-start gap-2.5 rounded-[12px] px-2 py-1 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]",
        flagged &&
          "bg-[var(--lk-status-warn-bg)] ring-2 ring-[var(--lk-status-warn-dot)]",
      )}
    >
      {/* 勾选框只有 16px：垫一块透明的 36px 标签在它下面，点周围也能勾上 */}
      <span className="relative flex shrink-0">
        <label
          htmlFor={checkboxId}
          aria-hidden="true"
          className={cn(
            "absolute -inset-2.5 rounded-full",
            disabled ? "cursor-not-allowed" : "cursor-pointer",
          )}
        />
        <Checkbox
          ref={checkboxRef}
          id={checkboxId}
          className="relative mt-px"
          checked={checked}
          disabled={disabled}
          aria-invalid={flagged ? true : undefined}
          onCheckedChange={(value) => onCheckedChange(value === true)}
        />
      </span>
      <div className="min-w-0">
        <label
          htmlFor={checkboxId}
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
              {t("luchikey.login.agreementTitle", {
                title: localizeAgreementTitle(doc, locale),
              })}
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
              {readingTitle}
            </DialogTitle>
            {agreement.updatedAt && (
              <DialogDescription className="text-[12.5px] text-[var(--lk-ink-3)]">
                {t("luchikey.login.agreementUpdated", {
                  date: agreement.updatedAt,
                })}
              </DialogDescription>
            )}
          </DialogHeader>
          {reading && (
            <AgreementDocumentBody
              document={reading}
              title={readingTitle ?? reading.title}
            />
          )}
          <DialogActions>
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
          </DialogActions>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export interface AgreementRecoveryOptions {
  /** 当前锁定了手动线路：提供「切回自动选线」快捷操作 */
  showAutoMirror?: boolean;
  mirrorSwitching?: boolean;
  onSwitchMirrorAuto?: () => void;
  /** 打开网络与代理设置 */
  onOpenProxy?: () => void;
}

const AGREEMENT_SLOW_LOAD_MS = 4_000;

function AgreementRecoveryActions({
  recovery,
}: {
  recovery?: AgreementRecoveryOptions;
}) {
  const { t } = useTranslation();
  const showAutoMirror = Boolean(
    recovery?.showAutoMirror && recovery?.onSwitchMirrorAuto,
  );
  const showProxy = Boolean(recovery?.onOpenProxy);
  if (!showAutoMirror && !showProxy) return null;

  return (
    <div className="flex flex-wrap items-center gap-1">
      {showAutoMirror && (
        <PillButton
          type="button"
          variant="link"
          size="sm"
          data-testid="lk-agreement-auto-mirror"
          className="-ms-2 h-auto px-2 py-0.5 text-[12px]"
          loading={recovery?.mirrorSwitching}
          disabled={recovery?.mirrorSwitching}
          onClick={recovery?.onSwitchMirrorAuto}
        >
          {t("luchikey.login.switchMirrorAuto")}
        </PillButton>
      )}
      {showProxy && (
        <PillButton
          type="button"
          variant="link"
          size="sm"
          data-testid="lk-agreement-open-proxy"
          className={cn(
            "h-auto px-2 py-0.5 text-[12px]",
            !showAutoMirror && "-ms-2",
          )}
          onClick={recovery?.onOpenProxy}
        >
          {t("luchikey.nav.checkProxy")}
        </PillButton>
      )}
    </div>
  );
}

/** 协议还在加载时占位；持续较久时补出切线/代理排查引导 */
export function AgreementLoading({
  recovery,
  slowAfterMs = AGREEMENT_SLOW_LOAD_MS,
}: {
  recovery?: AgreementRecoveryOptions;
  slowAfterMs?: number;
} = {}) {
  const { t } = useTranslation();
  const [slow, setSlow] = useState(false);
  const hasRecovery = Boolean(
    (recovery?.showAutoMirror && recovery?.onSwitchMirrorAuto) ||
      recovery?.onOpenProxy,
  );

  useEffect(() => {
    setSlow(false);
    const timer = window.setTimeout(() => setSlow(true), slowAfterMs);
    return () => window.clearTimeout(timer);
  }, [slowAfterMs]);

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
        <Loader2
          className="lk-icon h-3.5 w-3.5 shrink-0 motion-safe:animate-spin"
          aria-hidden="true"
        />
        <span>{t("luchikey.login.agreementLoading")}</span>
      </div>
      {slow && (
        <div
          data-testid="lk-agreement-slow-hint"
          className="flex flex-col gap-0.5 ps-[22px] text-[12px] leading-[17px] text-[var(--lk-ink-3)]"
        >
          <span>{t("luchikey.login.agreementLoadingSlow")}</span>
          {hasRecovery && <AgreementRecoveryActions recovery={recovery} />}
        </div>
      )}
    </div>
  );
}

/** 协议没加载出来：点一下重新取，并附切回自动选线/检查代理引导 */
export function AgreementLoadFailed({
  onRetry,
  recovery,
}: {
  onRetry: () => void;
  recovery?: AgreementRecoveryOptions;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        className="-my-1.5 flex min-h-9 items-center gap-2 self-start rounded-[10px] py-1.5 text-start text-[12.5px] font-semibold leading-[18px] text-[var(--lk-danger-fg)] hover:underline"
        onClick={onRetry}
      >
        <RefreshCw
          className="lk-icon h-3.5 w-3.5 shrink-0"
          aria-hidden="true"
        />
        {t("luchikey.login.agreementLoadFailed")}
      </button>
      <AgreementRecoveryActions recovery={recovery} />
    </div>
  );
}
