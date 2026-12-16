import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { focusManager, useQuery } from "@tanstack/react-query";
import { Info } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PasswordInput,
  PillButton,
} from "@/components/luchikey/kit";
import {
  isRelayError,
  relayAccountApi,
  type RelayAccountStatus,
} from "@/lib/api/relayAccount";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { relayQueryKeys } from "../account/queries";
import { AgreementGateField, useAgreementGate } from "./AgreementGate";
import { BrowserAuthSection } from "./BrowserAuthSection";
import { CaptchaImage } from "./CaptchaImage";
import { InlineNote } from "./FieldNotes";
import { ForgotNudge } from "./ForgotNudge";
import { FormAlert } from "./FormAlert";
import { OAuthAccountHint } from "./OAuthAccountHint";
import { TwoFactorStep } from "./TwoFactorStep";

/** 验证码到期前这么久就自动换一张 */
const CAPTCHA_RENEW_BEFORE_MS = 15_000;
/** 自动换验证码最快多久一次（网关给的有效期太短时不至于一直刷） */
const CAPTCHA_RENEW_MIN_MS = 5_000;
/** 密码错了这么多次后醒目提示「忘记密码」 */
const FORGOT_NUDGE_AFTER = 2;
/** 验证码答案最多多少个字符 */
const CAPTCHA_MAX_LENGTH = 16;

/** 图里的字隔得开，有人照着打空格；中文输入法还会打出全角字母。两样都不算错。 */
function cleanCaptchaAnswer(typed: string): string {
  return typed.normalize("NFKC").replace(/\s+/g, "");
}

interface LoginFormProps {
  onSignedIn: (status: RelayAccountStatus) => void;
  /** 预先填好的邮箱（改密码后回来、从注册或找回密码回来）：填了时光标直接放在密码框 */
  initialEmail?: string;
  /** 邮箱改了：登录页记着，到注册、找回密码里接着用 */
  onEmailChange?: (email: string) => void;
  /** 点了「忘记密码」：在应用里找回还是打开网页，由登录页决定 */
  onForgot: () => void;
  /** 站点没开放找回密码：点「忘记密码」只显示一句说明 */
  forgotClosed?: boolean;
  /** 「忘记密码」正等着站点设置（转圈，读到后接着办） */
  forgotBusy?: boolean;
  /** 上面摆着重新登录的说明：密码框带上它的 id，切过去时读屏一起念出原因 */
  noticeId?: string;
  /** 正在提交登录或两步验证：登录页锁住切换视图与「先不登录」 */
  onBusyChange?: (busy: boolean) => void;
  /** 网络/代理异常时跳转到「网络与代理设置」 */
  onOpenProxy?: () => void;
}

export function LoginForm({
  onSignedIn,
  initialEmail = "",
  onEmailChange,
  onForgot,
  forgotClosed = false,
  forgotBusy = false,
  noticeId,
  onBusyChange,
  onOpenProxy,
}: LoginFormProps) {
  const { t } = useTranslation();
  const ids = { email: useId(), password: useId(), captcha: useId() };
  // 只看打开时：邮箱带过来了，下一步是输密码
  const prefilled = initialEmail.trim() !== "";

  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  // kind：agreement 没勾协议、submit 没填好（本地就能说清）、request 网关拒绝或连不上
  // （只有这种在提示下面放「联系客服」）
  const [errorState, setErrorState] = useState<{
    message: string;
    kind: "agreement" | "submit" | "request";
  } | null>(null);
  const error = errorState?.message ?? null;
  const [submitNetworkError, setSubmitNetworkError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [browserAuthBusy, setBrowserAuthBusy] = useState(false);
  const formBusy = submitting || browserAuthBusy;
  const [wrongPasswords, setWrongPasswords] = useState(0);
  const [twoFactorEmail, setTwoFactorEmail] = useState<string | null>(null);
  const [forgotAsked, setForgotAsked] = useState(false);
  const [agreementAttention, setAgreementAttention] = useState(0);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const captchaInputRef = useRef<HTMLInputElement>(null);
  const agreement = useAgreementGate();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  useEffect(() => {
    if (twoFactorEmail === null) onBusyChange?.(formBusy);
  }, [formBusy, twoFactorEmail, onBusyChange]);

  const captchaQuery = useQuery({
    queryKey: [...relayQueryKeys.all, "captcha"],
    queryFn: () => relayAccountApi.captcha(),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    enabled: twoFactorEmail === null,
  });
  const captcha = captchaQuery.data;
  const refetchCaptcha = captchaQuery.refetch;
  const captchaExpiredWhileHiddenRef = useRef(false);

  const refreshCaptcha = () => {
    captchaExpiredWhileHiddenRef.current = false;
    setCaptchaAnswer("");
    void refetchCaptcha();
  };

  // 验证码 5 分钟过期：快到期时自动换一张，免得用户填完才发现过期。
  // 已经填的答案对应旧图，一起清掉；进入两步验证时暂停定时刷新；
  // 窗口未聚焦或在后台时不空转拉取新验证码，回到前台聚焦时再补刷。
  useEffect(() => {
    if (twoFactorEmail !== null || !captcha?.expiresIn) return;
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
  }, [captcha, refetchCaptcha, twoFactorEmail]);

  useEffect(() => {
    return focusManager.subscribe((focused) => {
      if (
        focused === false ||
        !focusManager.isFocused() ||
        twoFactorEmail !== null ||
        !captchaExpiredWhileHiddenRef.current ||
        (typeof document !== "undefined" && document.hidden)
      ) {
        return;
      }
      captchaExpiredWhileHiddenRef.current = false;
      setCaptchaAnswer("");
      void refetchCaptcha();
    });
  }, [refetchCaptcha, twoFactorEmail]);

  const canSubmit =
    !formBusy &&
    agreement.ready &&
    captcha !== undefined &&
    !captchaQuery.isError &&
    !captchaQuery.isFetching;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (
      browserAuthBusy ||
      !captcha ||
      captchaQuery.isError ||
      captchaQuery.isFetching ||
      inFlightRef.current
    ) {
      return;
    }
    const trimmedEmail = email.trim();
    const trimmedCaptcha = cleanCaptchaAnswer(captchaAnswer);
    if (!trimmedEmail) {
      setErrorState({
        message: t("luchikey.login.emailNeeded"),
        kind: "submit",
      });
      emailInputRef.current?.focus();
      return;
    }
    if (!password) {
      setErrorState({
        message: t("luchikey.login.passwordNeeded"),
        kind: "submit",
      });
      passwordInputRef.current?.focus();
      return;
    }
    if (!trimmedCaptcha) {
      setErrorState({
        message: t("luchikey.login.captchaNeeded"),
        kind: "submit",
      });
      captchaInputRef.current?.focus();
      return;
    }
    if (agreement.missing) {
      setErrorState({
        message: t("luchikey.login.agreementNeeded"),
        kind: "agreement",
      });
      setAgreementAttention((n) => n + 1);
      return;
    }
    inFlightRef.current = true;
    setSubmitting(true);
    setErrorState(null);
    setSubmitNetworkError(false);
    try {
      const outcome = await relayAccountApi.login({
        email: trimmedEmail,
        password,
        captchaId: captcha.captchaId,
        captchaAnswer: trimmedCaptcha,
      });
      if (!mountedRef.current) return;
      agreement.remember();
      if (outcome.status === "twoFactorRequired") {
        setTwoFactorEmail(outcome.emailMasked || trimmedEmail);
      } else {
        onSignedIn(outcome.account);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorState({ message: relayErrorMessage(t, err), kind: "request" });
      setSubmitNetworkError(
        !isRelayError(err) ||
          err.kind === "network" ||
          err.kind === "timeout" ||
          err.kind === "server",
      );
      if (isRelayError(err) && err.kind === "invalidCredentials") {
        setWrongPasswords((count) => count + 1);
      }
      // 仅当请求已实际到达网关业务校验时才换验证码；本地未发出（network/timeout/non-relay）保留原图免误清输入
      const captchaNotReached =
        !isRelayError(err) || err.kind === "network" || err.kind === "timeout";
      if (!captchaNotReached) {
        refreshCaptcha();
      }
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  if (twoFactorEmail !== null) {
    return (
      <TwoFactorStep
        email={twoFactorEmail}
        onSignedIn={onSignedIn}
        onBusyChange={onBusyChange}
        onRestart={(message) => {
          setTwoFactorEmail(null);
          setPassword("");
          // 原来那张验证码已经用掉，回来会换一张新的
          setCaptchaAnswer("");
          setErrorState(message ? { message, kind: "request" } : null);
        }}
      />
    );
  }

  // 站点没开放找回密码时点了也没处去：就地说一句（设置还没读到时先记下，读到后再判断）
  const askForgot = () => {
    if (formBusy) return;
    setForgotAsked(true);
    if (!forgotClosed) onForgot();
  };
  const nudging = wrongPasswords >= FORGOT_NUDGE_AFTER;

  return (
    <form className="flex flex-col gap-3" onSubmit={handleSubmit} noValidate>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.email} className={FIELD_LABEL_CLASS}>
          {t("luchikey.login.email")}
        </Label>
        <Input
          ref={emailInputRef}
          id={ids.email}
          type="email"
          autoComplete="username"
          autoFocus={!prefilled}
          readOnly={submitting}
          className={FIELD_CLASS}
          placeholder={t("luchikey.login.emailPlaceholder")}
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            onEmailChange?.(event.target.value);
          }}
        />
      </div>

      <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1.5">
        <Label
          htmlFor={ids.password}
          className={cn(FIELD_LABEL_CLASS, "col-start-1 row-start-1")}
        >
          {t("luchikey.login.password")}
        </Label>
        <div className="col-span-2 row-start-2">
          <PasswordInput
            ref={passwordInputRef}
            id={ids.password}
            autoComplete="current-password"
            autoFocus={prefilled}
            readOnly={submitting}
            aria-describedby={noticeId}
            value={password}
            onValueChange={setPassword}
          />
        </div>
        {/* 「忘记密码」高 36 好点，上下负边距把它压进标签那一行的高度里；放在输入框后使 Tab 顺着填表走 */}
        <PillButton
          variant="link"
          className="col-start-2 row-start-1 -my-[9px] -me-4 justify-self-end"
          loading={forgotBusy}
          disabled={submitting}
          onClick={askForgot}
        >
          {t("luchikey.login.forgot")}
        </PillButton>
        <div aria-live="polite" className="col-span-2 row-start-3 empty:hidden">
          {forgotClosed && forgotAsked && !nudging && (
            <InlineNote icon={Info}>
              {t("luchikey.accountErrors.passwordResetDisabled")}
            </InlineNote>
          )}
        </div>
      </div>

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
            readOnly={submitting}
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
            disabled={submitting}
            onRefresh={refreshCaptcha}
          />
        </div>
        {!captchaQuery.isError && (
          <p className="m-0 text-end text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
            {t("luchikey.login.captchaHint")}
          </p>
        )}
        {captchaQuery.isError && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] leading-[17px] text-[var(--lk-danger-fg)]">
            <span className="min-w-0 flex-1">
              {relayErrorMessage(t, captchaQuery.error)}
            </span>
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

      <AgreementGateField
        gate={agreement}
        disabled={submitting}
        attention={agreementAttention}
        onAgreed={() =>
          setErrorState((prev) => (prev?.kind === "agreement" ? null : prev))
        }
      />

      {error && (
        <div className="flex flex-col gap-1">
          <FormAlert
            contact={
              errorState?.kind === "request"
                ? { topic: t("luchikey.contact.topics.login"), detail: error }
                : undefined
            }
          >
            {error}
          </FormAlert>
          {submitNetworkError && onOpenProxy && (
            <PillButton
              type="button"
              variant="link"
              size="sm"
              className="-ms-2 h-auto self-start px-2 py-0.5 text-[12.5px]"
              onClick={onOpenProxy}
            >
              {t("luchikey.nav.checkProxy")}
            </PillButton>
          )}
        </div>
      )}
      {nudging && <ForgotNudge closed={forgotClosed} onForgot={askForgot} />}

      <PillButton
        type="submit"
        size="lg"
        fullWidth
        className="mt-1"
        loading={submitting}
        disabled={!canSubmit}
      >
        {submitting
          ? t("luchikey.login.submitting")
          : t("luchikey.login.submit")}
      </PillButton>

      <BrowserAuthSection
        context="login"
        beforeStart={() => {
          if (!agreement.ready) return false;
          if (agreement.missing) {
            setErrorState({
              message: t("luchikey.login.agreementNeeded"),
              kind: "agreement",
            });
            setAgreementAttention((n) => n + 1);
            return false;
          }
          return true;
        }}
        onSignedIn={(status) => {
          agreement.remember();
          onSignedIn(status);
        }}
        disabled={submitting || !agreement.ready}
        onBusyChange={setBrowserAuthBusy}
      />

      <OAuthAccountHint
        onForgot={askForgot}
        forgotClosed={forgotClosed}
        disabled={formBusy}
      />
    </form>
  );
}
