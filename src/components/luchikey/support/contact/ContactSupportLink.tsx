import { useTranslation } from "react-i18next";
import { Headset } from "lucide-react";
import { cn } from "@/lib/utils";
import { useContactSupport } from "./ContactCenter";
import type { ContactContext } from "./contactTypes";

/**
 * 出错的地方旁边的「联系客服」小链接（登录失败、充值失败、兑换失败……）：
 * 点开联系客服对话框，并把出了什么问题带过去。
 */
export function ContactSupportLink({
  topic,
  detail,
  className,
}: ContactContext & { className?: string }) {
  const { t } = useTranslation();
  const contact = useContactSupport();
  return (
    <button
      type="button"
      onClick={() => contact.open({ topic, detail })}
      className={cn(
        "inline-flex items-center gap-1 rounded-full text-[12.5px] font-semibold text-[var(--lk-link)] underline-offset-2 hover:underline focus-visible:underline",
        className,
      )}
    >
      <Headset aria-hidden="true" className="lk-icon h-3.5 w-3.5 shrink-0" />
      {t("luchikey.contact.link")}
    </button>
  );
}
