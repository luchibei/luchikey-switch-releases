import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { PillButton, useCopyFeedback } from "@/components/luchikey/kit";
import { problemSummary } from "./contactChannels";

/**
 * 对话框顶部：遇到的问题（一句话 + 细节），可以一键复制给客服。
 * 没有一句话说明时标题写「你遇到的问题」。
 */
export function ContactProblemBox({
  topic,
  detail,
}: {
  topic?: string;
  detail?: string;
}) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  const heading = topic?.trim() || t("luchikey.contact.problem");
  const body = detail?.trim() ?? "";
  const summary = problemSummary(topic, detail);
  if (!summary) return null;
  return (
    <section
      aria-label={t("luchikey.contact.problem")}
      className="flex items-start gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3.5 py-2.5 text-[var(--lk-status-warn-fg)]"
    >
      <div className="min-w-0 flex-1">
        <p className="m-0 text-[12.5px] font-bold leading-[18px]">{heading}</p>
        {body && (
          <p
            data-testid="lk-contact-problem-detail"
            className="m-0 mt-0.5 select-text whitespace-pre-wrap break-words text-[12.5px] leading-[18px] [overflow-wrap:anywhere]"
          >
            {body}
          </p>
        )}
      </div>
      <PillButton
        size="sm"
        variant="white"
        icon={copied ? Check : Copy}
        aria-label={t("luchikey.contact.copyProblem")}
        onClick={() =>
          void copy(summary, {
            successMessage: t("luchikey.contact.problemCopied"),
            errorMessage: t("luchikey.contact.copyFailed"),
          })
        }
      >
        {t("luchikey.contact.copy")}
      </PillButton>
    </section>
  );
}
