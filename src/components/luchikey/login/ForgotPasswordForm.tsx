import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { focusManager, useQuery } from "@tanstack/react-query";
import { ArrowUpRight, MailCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import {
  isRelayError,
  relayAccountApi,
  type RelayAccountStatus,
} from "@/lib/api/relayAccount";
import { authApi } from "@/lib/api/relayAuthPublic";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { relayQueryKeys } from "../account/queries";
import { useCooldown } from "../account/useCooldown";
import { useMirrorOriginSwitch } from "../shell/MirrorOriginMenu";
import { useMountedRef } from "@/hooks/useMountedRef";
import {
  BrowserAuthSection,
  type BrowserAuthSettings,
} from "./BrowserAuthSection";
import { CaptchaImage } from "./CaptchaImage";
import { FieldNote, InlineNote } from "./FieldNotes";
import { FormAlert } from "./FormAlert";
import { emailProblem } from "./authRules";
import { emailMessage } from "./authMessages";

/** 网关对同一个邮箱 30 秒内的重发不会真的发：按钮也等 30 秒，免得用户以为发了 */
const RESEND_WAIT_SECONDS = 30;
const CAPTCHA_RENEW_BEFORE_MS = 15_000;
const CAPTCHA_RENEW_MIN_MS = 5_000;
const CAPTCHA_MAX_LENGTH = 16;

function cleanCaptchaAnswer(typed: string): string {
  return typed.normalize("NFKC").replace(/\s+/g, "");
}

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
  onOpenProxy?: () => void;
  onRetrySettings?: () => void;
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
  onOpenProxy,
  onRetrySettings,
}: ForgotPasswordFormProps) {
  const { t } = useTranslation();
  const {
    preferredOrigin,
    switching: mirrorSwitching,
    selectMirror,
  } = useMirrorOriginSwitch();
  const ids = { email: useId(), emailNote: useId(), captcha: useId() };
  const externalCaptcha = settings?.externalCaptcha === true;
  const [email, setEmail] = useState(initialEmail);
  const [emailError, setEmailError] = useState<string | undefined>();
  const [captchaAnswer, setCaptchaAnswer] = useState("");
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
  const captchaInputRef = useRef<HTMLInputElement>(null);
  const resetRef = useRef<HTMLButtonElement>(null);
  const { remaining, start } = useCooldown();
  const emailCooldown =
    remaining > 0 && email.trim().toLowerCase() === cooldownEmail;
  const showCaptcha = !externalCaptcha && !emailCooldown;

  const captchaQuery = useQuery({
    queryKey: [...relayQueryKeys.all, "captcha"],
    queryFn: () => relayAccountApi.captcha(),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    enabled: showCaptcha,
  });
  const captcha = captchaQuery.data;
  const refetchCaptcha = captchaQuery.refetch;
  const captchaExpiredWhileHiddenRef = useRef(false);

  const refreshCaptcha = () => {
    captchaExpiredWhileHiddenRef.current = false;
    setCaptchaAnswer("");
    onRetrySettings?.();
    void refetchCaptcha();
  };

  useEffect(() => {
    if (!showCaptcha) {
      captchaExpiredWhileHiddenRef.current = false;
      return;
    }
    if (!captcha?.expiresIn) return;
    const delay = Math.max(
      CAPTCHA_RENEW_MIN_MS,
      captcha.expiresIn * 1000 - CAPTCHA_RENEW_BEFORE_MS,
    );
    const timer = setTimeout(() => {
      if (
        !focusManager.isFocused() ||
        (typeof document !== "undefined" && document.hidden)
      ) {
        captchaExpiredWhileHiddenRef.current = true;
        return;
      }
      captchaExpiredWhileHiddenRef.current = false;
      setCaptchaAnswer("");
      void refetchCaptcha();
    }, delay);
    return () => clearTimeout(timer);
  }, [captcha, refetchCaptcha, showCaptcha]);

  useEffect(() => {
    return focusManager.subscribe((focused) => {
      if (
        focused === false ||
        !focusManager.isFocused() ||
        !showCaptcha ||
        !captchaExpiredWhileHiddenRef.current ||
        (typeof document !== "undefined" && document.hidden)
      ) {
        return;
      }
      captchaExpiredWhileHiddenRef.current = false;
      setCaptchaAnswer("");
      void refetchCaptcha();
    });
  }, [refetchCaptcha, showCaptcha]);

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
    const trimmedCaptcha = cleanCaptchaAnswer(captchaAnswer);
    if (!externalCaptcha) {
      if (!captcha || captchaQuery.isError || captchaQuery.isFetching) return;
      if (!trimmedCaptcha) {
        setError(t("luchikey.login.captchaNeeded"));
        captchaInputRef.current?.focus();
        return;
      }
    }
    const target = email.trim();
    const key = target.toLowerCase();
    inFlight.current = true;
    setSending(true);
    setError(null);
    try {
      await authApi.forgotPassword(
        target,
        !externalCaptcha && captcha
          ? { captchaId: captcha.captchaId, captchaAnswer: trimmedCaptcha }
          : undefined,
      );
      if (!mountedRef.current) return;
      setSentTo(target);
      setCooldownEmail(key);
      setCaptchaAnswer("");
      setSends((count) => count + 1);
      start(RESEND_WAIT_SECONDS);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(relayErrorMessage(t, err));
      if (isRelayError(err) && err.kind === "rateLimited") {
        setCooldownEmail(key);
        setCaptchaAnswer("");
        start(err.retryAfter ?? RESEND_WAIT_SECONDS);
        return;
      }
      const captchaNotReached =
        !isRelayError(err) || err.kind === "network" || err.kind === "timeout";
      if (!externalCaptcha && !captchaNotReached) {
        refreshCaptcha();
      }
      if (
        !externalCaptcha &&
        isRelayError(err) &&
        err.kind === "captchaInvalid"
      ) {
        captchaInputRef.current?.focus();
      }
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setSending(false);
    }
  };

  const captchaBlocked =
    !externalCaptcha &&
    (!captcha || captchaQuery.isError || captchaQuery.isFetching);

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
            const next = event.target.value;
            setEmail(next);
            onEmailChange(next);
            setEmailError(undefined);
            if (
              sentTo &&
              next.trim().toLowerCase() !== sentTo.trim().toLowerCase()
            ) {
              setSentTo(null);
            }
            if (error) setError(null);
          }}
        />
        {emailError && (
          <FieldNote id={ids.emailNote} tone="error">
            {emailError}
          </FieldNote>
        )}
      </div>

      {showCaptcha && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.captcha} className={FIELD_LABEL_CLASS}>
            {t("luchikey.login.captcha")}
          </Label>
          <div className="flex items-center gap-2">
            <Input
              ref={captchaInputRef}
              id={ids.captcha}
              autoComplete="off"
              spellCheck={false}
              maxLength={CAPTCHA_MAX_LENGTH}
              readOnly={formBusy}
              className={cn(
                FIELD_CLASS,
                "min-w-0 flex-1 uppercase tracking-[0.2em] placeholder:normal-case placeholder:tracking-normal",
              )}
              placeholder={t("luchikey.login.captchaPlaceholder")}
              value={captchaAnswer}
              onChange={(event) => setCaptchaAnswer(event.target.value)}
            />
            <CaptchaImage
              imageDataUrl={captcha?.imageDataUrl}
              loading={captchaQuery.isFetching}
              failed={captchaQuery.isError}
              disabled={formBusy}
              onRefresh={refreshCaptcha}
            />
          </div>
          {!captchaQuery.isError && (
            <p className="m-0 text-end text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
              {t("luchikey.login.captchaHint")}
            </p>
          )}
          {captchaQuery.isError && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] leading-[17px] text-[var(--lk-danger-fg)]">
              <span className="min-w-0 flex-1">
                {relayErrorMessage(t, captchaQuery.error)}
              </span>
              {(preferredOrigin !== null || onOpenProxy) && (
                <div className="flex shrink-0 flex-wrap items-center gap-1">
                  {preferredOrigin !== null && (
                    <PillButton
                      type="button"
                      variant="link"
                      size="sm"
                      className={cn(
                        "h-auto px-2 py-0.5 text-[12px]",
                        !onOpenProxy && "-me-2",
                      )}
                      loading={mirrorSwitching}
                      disabled={mirrorSwitching}
                      onClick={() => void selectMirror(null)}
                    >
                      {t("luchikey.login.switchMirrorAuto")}
                    </PillButton>
                  )}
                  {onOpenProxy && (
                    <PillButton
                      type="button"
                      variant="link"
                      size="sm"
                      className="-me-2 h-auto px-2 py-0.5 text-[12px]"
                      onClick={onOpenProxy}
                    >
                      {t("luchikey.nav.checkProxy")}
                    </PillButton>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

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
        disabled={emailCooldown || formBusy || captchaBlocked}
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
