import { useTranslation } from "react-i18next";
import { KeyRound } from "lucide-react";
import { ContactSupportLink } from "../support/contact/ContactSupportLink";

/**
 * 密码连着输错后的提醒：再错会被暂时锁定，可以先去重设密码。站点没开放找回密码时
 * 不给「忘记密码」，改说联系客服（点了也重设不了），并给出「联系客服」入口。
 */
export function ForgotNudge({
  closed,
  onForgot,
}: {
  closed: boolean;
  onForgot: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-start gap-2.5 rounded-[16px] bg-[var(--lk-notice-bg)] px-3 py-2.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
      <KeyRound
        aria-hidden="true"
        className="lk-icon mt-px h-4 w-4 shrink-0 text-[var(--lk-badge-amber-fg)]"
      />
      {closed ? (
        <div className="flex min-w-0 flex-col items-start gap-1">
          <p className="m-0">{t("luchikey.auth.forgotNudgeClosed")}</p>
          <ContactSupportLink
            topic={t("luchikey.contact.topics.forgot")}
            detail={t("luchikey.auth.forgotNudgeClosed")}
          />
        </div>
      ) : (
        <p className="min-w-0">
          {t("luchikey.login.forgotNudge")}{" "}
          <button
            type="button"
            className="rounded-[6px] font-bold text-[var(--lk-link)] underline hover:text-[var(--lk-link-hover)]"
            onClick={onForgot}
          >
            {t("luchikey.login.forgot")}
          </button>
        </p>
      )}
    </div>
  );
}
