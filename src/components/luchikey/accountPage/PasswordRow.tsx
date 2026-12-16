import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import type { Profile } from "@/lib/api/relayProfile";
import { ChangePasswordDialog } from "./ChangePasswordDialog";
import { AccountRow } from "./parts";

/**
 * 「登录与安全」里的登录密码。第三方登录注册的账号（`emailBound === false`）还没有密码，
 * 也就改不了：只说一句先绑定登录邮箱（绑定时设的密码就是登录密码），不给按钮。
 */
export function PasswordRow({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  if (!profile.emailBound) {
    return (
      <AccountRow
        icon={KeyRound}
        tone="slate"
        title={t("luchikey.password.title")}
        hint={t("luchikey.password.noPassword")}
      />
    );
  }

  return (
    <>
      <AccountRow
        icon={KeyRound}
        tone="blue"
        title={t("luchikey.password.title")}
        hint={t("luchikey.password.hint")}
        trailing={
          <PillButton
            ref={buttonRef}
            variant="soft"
            onClick={() => setOpen(true)}
          >
            {t("luchikey.password.change")}
          </PillButton>
        }
      />
      <ChangePasswordDialog
        open={open}
        onOpenChange={setOpen}
        email={profile.email}
        onCloseAutoFocus={(event) => {
          // 没有 DialogTrigger：自己把焦点送回「修改密码」
          event.preventDefault();
          buttonRef.current?.focus();
        }}
      />
    </>
  );
}
