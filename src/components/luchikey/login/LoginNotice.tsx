import { useTranslation } from "react-i18next";
import { KeyRound, LogOut, Mail, ShieldCheck, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { IconCircleButton } from "@/components/luchikey/kit";
import type { LoginNotice as LoginNoticeData } from "../account/RelayAccountProvider";

type NoticeKind = LoginNoticeData["kind"];

const NOTICE_TEXT: Record<NoticeKind, string> = {
  passwordChanged: "luchikey.auth.notice.passwordChanged",
  emailBound: "luchikey.auth.notice.emailBound",
  emailChanged: "luchikey.auth.notice.emailChanged",
  signedOutEverywhere: "luchikey.auth.notice.signedOutEverywhere",
  passwordReset: "luchikey.auth.notice.passwordReset",
};

const NOTICE_ICON: Record<NoticeKind, LucideIcon> = {
  passwordChanged: KeyRound,
  emailBound: Mail,
  emailChanged: Mail,
  signedOutEverywhere: LogOut,
  passwordReset: ShieldCheck,
};

/**
 * 登录页上的说明：这个应用的登录是因为改了密码、换了登录邮箱、退出了所有设备、重设了密码
 * 才没的。不是出错，用浅蓝不用红；role="status"。用户看过可以关掉。
 */
export function LoginNotice({
  id,
  notice,
  onDismiss,
}: {
  id?: string;
  notice: LoginNoticeData;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const Icon = NOTICE_ICON[notice.kind];
  return (
    <div
      id={id}
      role="status"
      className="flex items-start gap-2.5 rounded-[16px] bg-[var(--lk-status-info-bg)] py-1.5 pe-1.5 ps-3"
    >
      <Icon
        aria-hidden="true"
        className="lk-icon mt-2 h-4 w-4 shrink-0 text-[var(--lk-status-info-fg)]"
      />
      <p className="m-0 min-w-0 flex-1 break-words py-1.5 text-[13px] font-semibold leading-5 text-[var(--lk-ink-1)]">
        {t(NOTICE_TEXT[notice.kind], { email: notice.email })}
      </p>
      <IconCircleButton
        variant="ghost"
        size={32}
        icon={X}
        aria-label={t("luchikey.auth.notice.dismiss")}
        onClick={onDismiss}
      />
    </div>
  );
}
