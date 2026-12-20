import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, MailCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { isRelayError, type RelayAccountStatus } from "@/lib/api/relayAccount";
import { authApi } from "@/lib/api/relayAuthPublic";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useCooldown } from "../account/useCooldown";
import { useMountedRef } from "@/hooks/useMountedRef";
import {
  BrowserAuthSection,
  type BrowserAuthSettings,
} from "./BrowserAuthSection";
import { FieldNote, InlineNote } from "./FieldNotes";
import { FormAlert } from "./FormAlert";
import { emailProblem } from "./authRules";
import { emailMessage } from "./authMessages";

/** 网关对同一个邮箱 30 秒内的重发不会真的发：按钮也等 30 秒，免得用户以为发了 */
const RESEND_WAIT_SECONDS = 30;

interface ForgotPasswordFormProps {
  initialEmail: string;
  onEmailChange: (email: string) => void;
  /** 改好新密码后去登录（带回邮箱，光标在密码框） */
  onSignIn: (email: string) => void;
  /** 去粘贴邮件里的重设链接 */
  onReset: () => void;
  /** 在网页控制台的找回密码页办 */
  onOpenWeb: () => void;
  /** 站点公开设置（用于判断是否展示外部人机验证浏览器通道） */
  settings?: BrowserAuthSettings | null;
  /** 通过浏览器人机验证完成登录后回传会话 */
  onSignedIn?: (status: RelayAccountStatus) => void;
  onBusyChange?: (busy: boolean) => void;
}

/**
 * 找回密码：给邮箱发重设邮件。网关不管这个邮箱注册过没有都回成功（不泄露谁注册过），
 * 所以发出后一律说「如果注册过，邮件已经发出」。
 */
export function ForgotPasswordForm({
  initialEmail,
  onEmailChange,
  onSignIn,
  onReset,
  onOpenWeb,
  settings,
  onSignedIn,
  onBusyChange,
}: ForgotPasswordFormProps) {
  const { t } = useTranslation();
  const ids = { email: useId(), emailNote: useId() };
  const [email, setEmail] = useState(initialEmail);
  const [emailError, setEmailError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [cooldownEmail, setCooldownEmail] = useState<string | null>(null);
  const [sends, setSends] = useState(0);
  const [sending, setSending] = useState(false);
  const [browserAuthBusy, setBrowserAuthBusy] = useState(false);
  const formBusy = sending || browserAuthBusy;
  const inFlight = useRef(false);
  const mountedRef = useMountedRef();
  const emailRef = useRef<HTMLInputElement>(null);
  const resetRef = useRef<HTMLButtonElement>(null);
  const { remaining, start } = useCooldown();
  const emailCooldown =
    remaining > 0 && email.trim().toLowerCase() === cooldownEmail;

  useEffect(
    () => () => {
      onBusyChange?.(false);
    },
    [onBusyChange],
  );

  useEffect(() => {
    onBusyChange?.(formBusy);
  }, [formBusy, onBusyChange]);

  // 发出去以后发送按钮要等 30 秒（禁用的按钮留不住焦点）：焦点交给下一步「去重设」
  useEffect(() => {
    if (sends > 0) resetRef.current?.focus();
  }, [sends]);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current || browserAuthBusy || emailCooldown) return;
    const problem = emailMessage(t, emailProblem(email));
    if (problem) {
      setEmailError(problem);
      emailRef.current?.focus();
      return;
    }
    const target = email.trim();
    const key = target.toLowerCase();
    inFlight.current = true;
    setSending(true);
    setError(null);
    try {
      await authApi.forgotPassword(target);
      if (!mountedRef.current) return;
      setSentTo(target);
      setCooldownEmail(key);
      setSends((count) => count + 1);
      start(RESEND_WAIT_SECONDS);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(relayErrorMessage(t, err));
      if (isRelayError(err) && err.kind === "rateLimited") {
        setCooldownEmail(key);
        start(err.retryAfter ?? RESEND_WAIT_SECONDS);
      }
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setSending(false);
    }
  };

  const sendLabel = sending
    ? t("luchikey.auth.forgot.sending")
    : emailCooldown
      ? t("luchikey.code.resendIn", { n: remaining })
      : sentTo
        ? t("luchikey.code.resend")
        : t("luchikey.auth.forgot.send");

  return (
    <form className="flex flex-col gap-3" onSubmit={send} noValidate>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.email} className={FIELD_LABEL_CLASS}>
          {t("luchikey.login.email")}
        </Label>
        <Input
          ref={emailRef}
          id={ids.email}
          type="email"
          autoComplete="username"
          autoFocus
          disabled={formBusy}
          className={FIELD_CLASS}
          placeholder={t("luchikey.login.emailPlaceholder")}
          value={email}
          aria-invalid={emailError ? true : undefined}
          aria-describedby={emailError ? ids.emailNote : undefined}
          onChange={(event) => {
            setEmail(event.target.value);
            onEmailChange(event.target.value);
            setEmailError(undefined);
          }}
        />
        {emailError && (
          <FieldNote id={ids.emailNote} tone="error">
            {emailError}
          </FieldNote>
        )}
      </div>

      <div aria-live="polite" className="empty:hidden">
        {sentTo && (
          <InlineNote icon={MailCheck}>
            {t("luchikey.auth.forgot.sent", { email: sentTo })}
            <br />
            {t("luchikey.auth.forgot.sentNext")}
          </InlineNote>
        )}
      </div>
      {error && (
        <FormAlert
          contact={{
            topic: t("luchikey.contact.topics.forgot"),
            detail: error,
          }}
        >
          {error}
        </FormAlert>
      )}

      {/* 发出去以后引导直接在邮件里改密码，主按钮改为「改好了，去登录」 */}
      {sentTo && (
        <PillButton
          ref={resetRef}
          size="lg"
          fullWidth
          disabled={formBusy}
          onClick={() => onSignIn(sentTo)}
        >
          {t("luchikey.auth.forgot.backToSignIn")}
        </PillButton>
      )}
      <PillButton
        type="submit"
        size="lg"
        fullWidth
        variant={sentTo ? "outline" : "primary"}
        loading={sending}
        disabled={emailCooldown || formBusy}
      >
        <span className="lk-num">{sendLabel}</span>
      </PillButton>

      <BrowserAuthSection
        context="forgot"
        settings={settings}
        onSignedIn={onSignedIn}
        disabled={sending}
        onBusyChange={setBrowserAuthBusy}
      />

      <div className="flex flex-col items-start">
        <PillButton
          variant="link"
          size="sm"
          className="-ms-3"
          disabled={formBusy}
          onClick={onReset}
        >
          {sentTo
            ? t("luchikey.auth.forgot.pasteInstead")
            : t("luchikey.auth.forgot.haveEmail")}
        </PillButton>
        <PillButton
          variant="link"
          size="sm"
          className="-ms-3"
          trailingIcon={ArrowUpRight}
          disabled={formBusy}
          onClick={onOpenWeb}
        >
          {t("luchikey.auth.forgot.openWeb")}
        </PillButton>
      </div>
    </form>
  );
}
