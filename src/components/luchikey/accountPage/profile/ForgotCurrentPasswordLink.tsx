import { useContext, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Mail } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { useMountedRef } from "@/hooks/useMountedRef";
import { authApi } from "@/lib/api/relayAuthPublic";
import { settingsApi } from "@/lib/api/settings";
import { relayConsoleUrl } from "@/lib/luchikey/console";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useGatewaySettings } from "../../account/queries";
import { useRelayAccount } from "../../account/RelayAccountProvider";

interface ForgotCurrentPasswordLinkProps {
  email?: string;
  disabled?: boolean;
}

/**
 * 改密码 / 更换登录邮箱 / 删除通行密钥弹窗里的「忘记/重设密码」逃生口：
 * 通过邮箱验证码登录注册的账号由后端分配随机不可知密码，这里提供一键发重设邮件（开启外部人机验证时跳转网页）的入口。
 * 当站点明确关闭 `passwordResetEnabled === false` 时隐藏。
 */
export function ForgotCurrentPasswordLink(
  props: ForgotCurrentPasswordLinkProps,
) {
  const queryClient = useContext(QueryClientContext);
  if (!queryClient) {
    return (
      <ForgotCurrentPasswordInner
        {...props}
        passwordResetEnabled
        externalCaptcha={false}
      />
    );
  }
  return <ForgotCurrentPasswordWithSettings {...props} />;
}

function ForgotCurrentPasswordWithSettings(
  props: ForgotCurrentPasswordLinkProps,
) {
  const settings = useGatewaySettings().data;
  if (settings?.passwordResetEnabled === false) return null;
  return (
    <ForgotCurrentPasswordInner
      {...props}
      passwordResetEnabled
      externalCaptcha={settings?.externalCaptcha === true}
    />
  );
}

function ForgotCurrentPasswordInner({
  email = "",
  disabled = false,
  passwordResetEnabled,
  externalCaptcha,
}: ForgotCurrentPasswordLinkProps & {
  passwordResetEnabled: boolean;
  externalCaptcha: boolean;
}) {
  const { t } = useTranslation();
  const relay = useRelayAccount();
  const mountedRef = useMountedRef();
  const inFlightRef = useRef(false);
  const [sending, setSending] = useState(false);
  const [sentEmail, setSentEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!passwordResetEnabled) return null;

  const trimmedEmail = email.trim();
  const useWeb = externalCaptcha || !trimmedEmail;
  const origin = relay?.status?.effectiveOrigin ?? relay?.status?.host;

  const handleClick = async () => {
    if (disabled || sending || inFlightRef.current) return;
    setError(null);
    if (useWeb) {
      const url = relayConsoleUrl("forgotPassword", origin);
      try {
        await settingsApi.openExternal(url);
      } catch {
        toast.error(t("luchikey.password.forgotCurrentOpenFailed", { url }));
      }
      return;
    }
    inFlightRef.current = true;
    setSending(true);
    try {
      await authApi.forgotPassword(trimmedEmail);
      if (!mountedRef.current) return;
      setSentEmail(trimmedEmail);
      toast.success(
        t("luchikey.password.forgotCurrentSent", { email: trimmedEmail }),
      );
    } catch (err) {
      if (!mountedRef.current) return;
      setError(
        t("luchikey.password.forgotCurrentFailed", {
          reason: relayErrorMessage(t, err),
        }),
      );
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSending(false);
    }
  };

  return (
    <div
      data-testid="lk-forgot-password-hatch"
      className="flex flex-col gap-1 text-[12px] leading-4 text-[var(--lk-ink-3)]"
    >
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span>{t("luchikey.password.forgotCurrentHint")}</span>
        <PillButton
          type="button"
          variant="link"
          size="sm"
          icon={useWeb ? undefined : Mail}
          trailingIcon={useWeb ? ArrowUpRight : undefined}
          loading={sending}
          disabled={disabled}
          className="h-auto p-0 text-[12px]"
          onClick={() => void handleClick()}
        >
          {sending
            ? t("luchikey.password.forgotCurrentSending")
            : useWeb
              ? t("luchikey.password.forgotCurrentWebAction")
              : t("luchikey.password.forgotCurrentAction")}
        </PillButton>
      </div>
      {sentEmail && (
        <p
          role="status"
          className="m-0 text-[12px] leading-4 text-[var(--lk-status-ok-fg)]"
        >
          {t("luchikey.password.forgotCurrentSent", { email: sentEmail })}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="m-0 text-[12px] leading-4 text-[var(--lk-danger-fg)]"
        >
          {error}
        </p>
      )}
    </div>
  );
}
