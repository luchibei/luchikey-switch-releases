import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, FileDown } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DialogActions,
  PillButton,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { useMountedRef } from "@/hooks/useMountedRef";
import { totpApi } from "@/lib/api/relayTotp";
import { reportFrontendError } from "@/lib/frontendLogger";
import { toast } from "@/lib/toast";
import { recoveryCodesFileText } from "./otpauth";
import { StepNotice } from "./StepNotice";

/** TXT 里的生成时间：按界面语言写年月日时分 */
function formatGeneratedAt(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

interface RecoveryCodesStepProps {
  /** 网关刚给的恢复码（只给这一次，不再取） */
  codes: readonly string[];
  email: string;
  /** 用户勾了「存好了」并点了「完成」 */
  onDone: () => void;
}

/**
 * 恢复码：两列等宽字，「复制全部」「保存为 TXT」，勾上「我已经把恢复码存好了」才能点「完成」。
 * 这一步对话框关不掉（Esc、点外面都不行，由对话框管），码只在这里的状态里，点「完成」就没了。
 */
export function RecoveryCodesStep({
  codes,
  email,
  onDone,
}: RecoveryCodesStepProps) {
  const { t, i18n } = useTranslation();
  const confirmId = useId();
  const [stored, setStored] = useState(false);
  const [saving, setSaving] = useState(false);
  const [generatedAt] = useState(() => new Date());
  const listRef = useRef<HTMLUListElement>(null);
  const saveInFlightRef = useRef(false);
  const mountedRef = useMountedRef();
  const { copied, protection, copy } = useCopyFeedback();
  const empty = codes.length === 0;

  // 换到这一步时焦点放到码上：读屏先念出这一组码
  useEffect(() => {
    listRef.current?.focus();
  }, []);

  const copyAll = () => {
    void copy(codes.join("\n"), {
      secret: true,
      successMessage: t("luchikey.twoFactor.codes.copied"),
      fallbackMessage: t("luchikey.twoFactor.codes.copiedFallback"),
      errorMessage: t("luchikey.twoFactor.copyFailed"),
    });
  };

  const saveTxt = async () => {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaving(true);
    try {
      const content = recoveryCodesFileText(
        {
          header: t("luchikey.twoFactor.codes.fileHeader"),
          account: t("luchikey.twoFactor.codes.fileAccount", { email }),
          created: t("luchikey.twoFactor.codes.fileDate", {
            date: formatGeneratedAt(generatedAt, i18n.language),
          }),
        },
        codes,
      );
      const path = await totpApi.saveRecoveryCodes(content);
      if (!mountedRef.current) return;
      // 用户在保存对话框里点了取消：什么都不说
      if (path) toast.success(t("luchikey.twoFactor.codes.saved", { path }));
    } catch (error) {
      if (!mountedRef.current) return;
      reportFrontendError("[luchikey] Failed to save recovery codes", error);
      toast.error(t("luchikey.twoFactor.codes.saveFailed"));
    } finally {
      saveInFlightRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  return (
    <>
      <div className="min-h-0 flex-auto overflow-y-auto">
        <div className="flex flex-col gap-4 px-7 pb-2 pt-2">
          {empty ? (
            <StepNotice live>{t("luchikey.twoFactor.codes.empty")}</StepNotice>
          ) : (
            <>
              <StepNotice>{t("luchikey.twoFactor.codes.warning")}</StepNotice>
              <ul
                ref={listRef}
                tabIndex={-1}
                aria-label={t("luchikey.twoFactor.codes.listLabel")}
                className="m-0 grid list-none grid-cols-2 gap-x-6 gap-y-2 rounded-[18px] bg-[var(--lk-fill)] px-5 py-4 outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
              >
                {codes.map((code, index) => (
                  <li
                    key={`${index}:${code}`}
                    className="lk-num break-all text-center font-mono text-[15px] font-semibold leading-[22px] tracking-[0.06em] text-[var(--lk-ink-1)]"
                  >
                    {code}
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <PillButton
                  variant="outline"
                  icon={copied ? Check : Copy}
                  onClick={copyAll}
                >
                  {t("luchikey.twoFactor.codes.copyAll")}
                </PillButton>
                <PillButton
                  variant="outline"
                  icon={FileDown}
                  loading={saving}
                  onClick={() => void saveTxt()}
                >
                  {t("luchikey.twoFactor.codes.saveTxt")}
                </PillButton>
              </div>
              {protection === "fallback" && (
                <StepNotice live>
                  {t("luchikey.twoFactor.codes.copiedFallback")}
                </StepNotice>
              )}
              <label
                htmlFor={confirmId}
                className="flex cursor-pointer items-start gap-2.5 text-[13px] font-semibold leading-[19px] text-[var(--lk-ink-1)]"
              >
                <Checkbox
                  id={confirmId}
                  className="mt-0.5 shrink-0"
                  checked={stored}
                  onCheckedChange={setStored}
                />
                <span>{t("luchikey.twoFactor.codes.confirm")}</span>
              </label>
            </>
          )}
        </div>
      </div>
      <DialogActions>
        {/* 没拿到码时只剩这一个按钮：焦点直接给它 */}
        <PillButton
          autoFocus={empty}
          disabled={saving || (!stored && !empty)}
          onClick={onDone}
        >
          {t("luchikey.twoFactor.codes.done")}
        </PillButton>
      </DialogActions>
    </>
  );
}
