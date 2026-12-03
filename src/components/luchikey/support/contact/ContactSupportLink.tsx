import { useTranslation } from "react-i18next";
import { Headset } from "lucide-react";
import { cn } from "@/lib/utils";
import { useContactSupport } from "./ContactCenter";
import type { ContactContext } from "./contactTypes";

/**
 * 出错的地方旁边的「联系客服」小链接（登录失败、充值失败、兑换失败……）：
 * 点开联系客服对话框，并把出了什么问题带过去。`label` 换掉默认的「联系客服」字样。
 */
export function ContactSupportLink({
  topic,
  detail,
  fromTickets,
  label,
  className,
}: ContactContext & { label?: string; className?: string }) {
  const { t } = useTranslation();
  const contact = useContactSupport();
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      onClick={() => contact.open({ topic, detail, fromTickets })}
      className={cn(
        "inline-flex items-center gap-1 rounded-full text-[12.5px] font-semibold text-[var(--lk-link)] underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]",
        className,
      )}
    >
      <Headset aria-hidden="true" className="lk-icon h-3.5 w-3.5 shrink-0" />
      {label ?? t("luchikey.contact.link")}
    </button>
  );
}
