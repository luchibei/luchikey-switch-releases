import { useTranslation } from "react-i18next";
import { ArrowUpRight } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { useOpenRelayConsolePath } from "../useOpenRelayConsole";
import { affCodeShaped, consoleRegisterPath } from "./inviteLink";

interface WebRegisterHintProps {
  githubOAuthEnabled?: boolean;
  googleOAuthEnabled?: boolean;
  affCode: string;
  promoCode: string;
  promoEnabled: boolean;
  disabled?: boolean;
}

/** 注册页底部第三方注册引导：仅在站点开启 GitHub 或 Google 注册时展示 */
export function WebRegisterHint({
  githubOAuthEnabled = false,
  googleOAuthEnabled = false,
  affCode,
  promoCode,
  promoEnabled,
  disabled = false,
}: WebRegisterHintProps) {
  const { t } = useTranslation();
  const openConsolePath = useOpenRelayConsolePath();

  const providers: string[] = [];
  if (githubOAuthEnabled) providers.push("GitHub");
  if (googleOAuthEnabled) providers.push("Google");
  if (providers.length === 0) return null;

  const path = consoleRegisterPath({
    aff: affCodeShaped(affCode) ? affCode : undefined,
    promo: promoEnabled && promoCode.trim() ? promoCode.trim() : undefined,
  });

  return (
    <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
      {t("luchikey.auth.register.oauthWeb", {
        providers: providers.join(t("luchikey.auth.listSeparator")),
      })}{" "}
      <PillButton
        type="button"
        variant="link"
        size="sm"
        trailingIcon={ArrowUpRight}
        disabled={disabled}
        className="h-auto p-0 align-baseline text-[12px]"
        onClick={() => void openConsolePath(path)}
      >
        {t("luchikey.auth.register.oauthWebOpen")}
      </PillButton>
    </p>
  );
}
