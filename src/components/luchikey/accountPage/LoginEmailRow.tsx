import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Mail, MailPlus } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import type { Profile } from "@/lib/api/relayProfile";
import { LoginEmailDialog } from "./LoginEmailDialog";
import { AccountRow } from "./parts";
import { NoticeBox } from "./profile/formParts";

/**
 * 「登录与安全」里的登录邮箱：现在的邮箱和「更换」。第三方登录注册的账号还没有真的邮箱
 * （账号上记的是生成的占位邮箱，不显示）：说「还没有登录邮箱」，给「绑定邮箱」和一句琥珀色的提醒。
 */
export function LoginEmailRow({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const bound = profile.emailBound;

  return (
    <>
      <AccountRow
        icon={bound ? Mail : MailPlus}
        tone={bound ? "blue" : "amber"}
        title={t("luchikey.loginEmail.title")}
        hint={bound ? profile.email : t("luchikey.loginEmail.none")}
        trailing={
          <PillButton
            ref={buttonRef}
            variant="soft"
            // 只写「更换」时读屏听不出换什么
            aria-label={
              bound ? t("luchikey.loginEmail.changeLabel") : undefined
            }
            onClick={() => setOpen(true)}
          >
            {bound
              ? t("luchikey.loginEmail.change")
              : t("luchikey.loginEmail.bind")}
          </PillButton>
        }
      >
        {!bound && (
          <NoticeBox tone="warn">{t("luchikey.loginEmail.noneHint")}</NoticeBox>
        )}
      </AccountRow>
      <LoginEmailDialog
        open={open}
        onOpenChange={setOpen}
        profile={profile}
        onCloseAutoFocus={(event) => {
          // 没有 DialogTrigger：自己把焦点送回行里的按钮
          event.preventDefault();
          buttonRef.current?.focus();
        }}
      />
    </>
  );
}
