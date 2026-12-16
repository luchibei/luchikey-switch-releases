import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { PillButton, useCopyFeedback } from "@/components/luchikey/kit";
import { cn } from "@/lib/utils";

/** 文字奖品（如兑换说明、口令）：原样显示，可复制（每处各用一个复制反馈） */
export function PrizeText({
  text,
  align = "center",
}: {
  text: string;
  align?: "center" | "start";
}) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  if (!text) {
    return (
      <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
        {t("luchikey.lottery.textMissing")}
      </p>
    );
  }
  return (
    <div
      className={cn(
        "mt-1 flex w-full flex-col gap-2",
        align === "center" ? "items-center" : "items-start",
      )}
    >
      <p
        data-testid="lk-lottery-text-prize"
        className="m-0 w-full select-text whitespace-pre-wrap break-words rounded-[var(--lk-radius-inner)] bg-[var(--lk-fill)] px-3 py-2.5 text-start text-[13px] leading-5 text-[var(--lk-ink-1)] [overflow-wrap:anywhere]"
      >
        {text}
      </p>
      <PillButton
        variant="soft"
        size="sm"
        icon={copied ? Check : Copy}
        onClick={() =>
          void copy(text, {
            successMessage: t("luchikey.lottery.textCopied"),
            errorMessage: t("luchikey.lottery.copyFailed"),
          })
        }
      >
        {t("luchikey.lottery.copyText")}
      </PillButton>
    </div>
  );
}
