import { useId, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Copy } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import { RowNote } from "../parts";
import { formatCountdown, formatDeadline } from "./qqCode";

/**
 * 要在群里发的那句话（「绑定 <码>」，等宽、点一下整句选中）和「复制」，下面是有效期的倒计时。
 * 复制的是整句话，发到群里不用再改；复制成功的提示里不带绑定码。
 */
export function QqCodeBox({
  command,
  deadline,
  secondsLeft,
  copyRef,
}: {
  /** `bindingCommand(code)` 拼好的整句话 */
  command: string;
  /** 过期的时刻（本机 `Date.now()` 的毫秒数） */
  deadline: number;
  secondsLeft: number;
  copyRef?: Ref<HTMLButtonElement>;
}) {
  const { t, i18n } = useTranslation();
  const labelId = useId();

  const copy = async () => {
    try {
      await copyText(command);
      toast.success(t("luchikey.qqBot.commandCopied"));
    } catch {
      // 系统剪贴板的报错不往界面上放：用户可以手动选中那句话复制
      toast.error(t("luchikey.qqBot.copyFailed"));
    }
  };

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="lk-shadow-hairline flex flex-col gap-2 rounded-[var(--lk-radius-inner)] bg-[var(--lk-page)] px-3.5 py-3"
    >
      <span
        id={labelId}
        className="text-[12px] font-semibold leading-4 text-[var(--lk-ink-3)]"
      >
        {t("luchikey.qqBot.sendInGroup")}
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <code
          data-testid="lk-qq-command"
          className="min-w-0 flex-1 basis-[220px] select-all break-all font-mono text-[14px] font-bold leading-5 text-[var(--lk-ink-1)]"
        >
          {command}
        </code>
        <PillButton
          ref={copyRef}
          size="sm"
          variant="outline"
          icon={Copy}
          aria-label={t("luchikey.qqBot.copyCommand")}
          onClick={() => void copy()}
        >
          {t("luchikey.qqBot.copy")}
        </PillButton>
      </div>
      {/* 每秒变一次：不放进读屏的实时区域，免得一秒念一遍 */}
      <span className="lk-num text-[12px] leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.qqBot.expiresIn", {
          time: formatDeadline(deadline, i18n.language),
          left: formatCountdown(secondsLeft),
        })}
      </span>
      <RowNote>{t("luchikey.qqBot.waitingClaim")}</RowNote>
    </div>
  );
}
