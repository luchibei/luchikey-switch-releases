import { useTranslation } from "react-i18next";
import { CreditCard } from "lucide-react";
import { RoundBadge } from "@/components/luchikey/kit";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";

/** 网关没有配置任何付款方式时的空态面板 */
export function NoMethodsPanel() {
  const { t } = useTranslation();
  return (
    <div className="lk-panel flex flex-col items-center gap-2.5 px-6 py-8 text-center">
      <RoundBadge icon={CreditCard} tone="slate" size={40} />
      <p className="m-0 text-[14px] font-bold leading-5 text-[var(--lk-ink-1)]">
        {t("luchikey.pay.noMethods")}
      </p>
      <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
        {t("luchikey.pay.noMethodsHint")}
      </p>
      <ContactSupportLink topic={t("luchikey.pay.noMethodsTopic")} />
    </div>
  );
}
