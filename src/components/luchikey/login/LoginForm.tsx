import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { focusManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { Info } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  CodeInput,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PasswordInput,
  PillButton,
  SegmentedSwitch,
  SendCodeButton,
} from "@/components/luchikey/kit";
import {
  isRelayError,
  relayAccountApi,
  type RelayAccountStatus,
} from "@/lib/api/relayAccount";
import { authApi } from "@/lib/api/relayAuthPublic";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { relayQueryKeys, useGatewaySettings } from "../account/queries";
import { useCooldown } from "../account/useCooldown";
import { useMirrorOriginSwitch } from "../shell/MirrorOriginMenu";
import { affCodeFrom, emailProblem, suggestEmailTypo } from "./authRules";
import { affCodeShaped } from "./inviteLink";
import { AgreementLoadFailed } from "./AgreementField";
import { AgreementGateField, useAgreementGate } from "./AgreementGate";
import { BrowserAuthSection } from "./BrowserAuthSection";
import { CaptchaImage } from "./CaptchaImage";
import { InlineNote } from "./FieldNotes";
import { ForgotNudge } from "./ForgotNudge";
import { FormAlert } from "./FormAlert";
import { OAuthAccountHint } from "./OAuthAccountHint";
import { ReferralField } from "./ReferralField";
import { TwoFactorStep } from "./TwoFactorStep";

/** 验证码到期前这么久就自动换一张 */
const CAPTCHA_RENEW_BEFORE_MS = 15_000;
/** 自动换验证码最快多久一次（网关给的有效期太短时不至于一直刷） */
const CAPTCHA_RENEW_MIN_MS = 5_000;
/** 密码错了这么多次后醒目提示「忘记密码」 */
const FORGOT_NUDGE_AFTER = 2;
/** 验证码答案最多多少个字符 */
const CAPTCHA_MAX_LENGTH = 16;

class CaptchaNeededError extends Error {
  constructor() {
    super("CAPTCHA_NEEDED");
  }
}

/** 图里的字隔得开，有人照着打空格；中文输入法还会打出全角字母。两样都不算错。 */
function cleanCaptchaAnswer(typed: string): string {
  return typed.normalize("NFKC").replace(/\s+/g, "");
}

interface LoginFormProps {
  onSignedIn: (status: RelayAccountStatus) => void;
  /** 邮箱验证码首次创建账号并登录成功时的专用回调（未传时退回 onSignedIn 并弹欢迎提示） */
  onCreatedAccount?: (status: RelayAccountStatus) => void;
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
  /** 退出登录 / 切号场景下提前提示系统浏览器可能持有旧账号会话 */
  preferSwitchAccountHint?: boolean;
}

const SIX_DIGIT_CODE = /^\d{6}$/;

export function LoginForm({
  onSignedIn,
  onCreatedAccount,
  initialEmail = "",
  onEmailChange,
  onForgot,
  forgotClosed = false,
  forgotBusy = false,
  noticeId,
  onBusyChange,
  onOpenProxy,
  preferSwitchAccountHint = false,
}: LoginFormProps) {
  const { t } = useTranslation();
  const ids = {
    email: useId(),
    password: useId(),
    captcha: useId(),
    emailCode: useId(),
    inviteCode: useId(),
  };
  const queryClient = useQueryClient();
  const {
    preferredOrigin,
    switching: mirrorSwitching,
    selectMirror,
  } = useMirrorOriginSwitch();
  const gatewaySettings = useGatewaySettings(true).data;
  const externalCaptcha = gatewaySettings?.externalCaptcha === true;
  const emailCodeAllowed = !externalCaptcha;
  // 只看打开时：邮箱带过来了，下一步是输密码
  const prefilled = initialEmail.trim() !== "";

  const [loginMode, setLoginMode] = useState<"password" | "emailCode">(
    "password",
  );
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [codeCooldownEmail, setCodeCooldownEmail] = useState<string | null>(
    null,
  );
  const codeCooldown = useCooldown();
  const [createConfirm, setCreateConfirm] = useState<{
    email: string;
    suggestedEmail?: string;
  } | null>(null);
  const [createInviteCode, setCreateInviteCode] = useState("");
  const [createAffCode, setCreateAffCode] = useState("");
  const [createAffError, setCreateAffError] = useState<string | null>(null);
  const inviteInputRef = useRef<HTMLInputElement>(null);
  const createAffInputRef = useRef<HTMLInputElement>(null);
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
  const emailRef = useRef(email);
  emailRef.current = email;
  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const captchaInputRef = useRef<HTMLInputElement>(null);
  const emailCodeInputRef = useRef<HTMLInputElement>(null);
  const agreement = useAgreementGate();

  useEffect(() => {
    if (!emailCodeAllowed && loginMode === "emailCode") {
      setLoginMode("password");
      setCreateConfirm(null);
    }
  }, [emailCodeAllowed, loginMode]);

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

  const inCodeCooldown =
    codeCooldown.remaining > 0 &&
    email.trim().toLowerCase() === codeCooldownEmail;
  const showCaptcha =
    twoFactorEmail === null &&
    !externalCaptcha &&
    (loginMode === "password" || !inCodeCooldown);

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
    void refetchCaptcha();
  };

  const refetchErroredPublicSettings = () => {
    if (
      queryClient.getQueryState(relayQueryKeys.publicSettings)?.status ===
      "error"
    ) {
      void queryClient.refetchQueries({
        queryKey: relayQueryKeys.publicSettings,
      });
    }
  };

  const handleCaptchaRefreshClick = () => {
    refreshCaptcha();
    if (agreement.query.isError) {
      void agreement.query.refetch();
    }
    refetchErroredPublicSettings();
  };

  const handleAgreementRetry = () => {
    void agreement.query.refetch();
    if (captchaQuery.isError) {
      refreshCaptcha();
    }
    refetchErroredPublicSettings();
  };

  // 验证码 5 分钟过期：快到期时自动换一张，免得用户填完才发现过期。
  // 已经填的答案对应旧图，一起清掉；进入两步验证或邮箱验证码处于发送冷却时暂停定时刷新；
  // 窗口未聚焦或在后台时不空转拉取新验证码，回到前台聚焦时再补刷。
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

  const canSubmit =
    loginMode === "emailCode"
      ? !formBusy && agreement.ready
      : !formBusy &&
        agreement.ready &&
        captcha !== undefined &&
        !captchaQuery.isError &&
        !captchaQuery.isFetching;

  const emailReady = emailProblem(email, []) === null;
  const emailTypoSuggestion =
    loginMode === "emailCode" && !createConfirm
      ? suggestEmailTypo(email)
      : null;

  const captchaReady =
    captcha !== undefined && !captchaQuery.isError && !captchaQuery.isFetching;
  const trimmedCaptchaAnswer = cleanCaptchaAnswer(captchaAnswer);

  const sendLoginCode = async () => {
    const target = email.trim();
    const targetKey = target.toLowerCase();
    const trimmedCaptcha = cleanCaptchaAnswer(captchaAnswer);
    if (!captcha || !trimmedCaptcha) {
      captchaInputRef.current?.focus();
      throw new CaptchaNeededError();
    }
    setErrorState(null);
    setCreateConfirm(null);
    const { cooldownSeconds } = await authApi.sendVerifyCode(target, "login", {
      captchaId: captcha.captchaId,
      captchaAnswer: trimmedCaptcha,
    });
    if (!mountedRef.current) return cooldownSeconds;
    setCaptchaAnswer("");
    if (emailRef.current.trim().toLowerCase() === targetKey) {
      setCodeSentTo(target);
      setCodeCooldownEmail(targetKey);
      codeCooldown.start(cooldownSeconds);
      emailCodeInputRef.current?.focus();
    } else {
      refreshCaptcha();
    }
    return cooldownSeconds;
  };

  const submitEmailCode = async (confirmCreate: boolean) => {
    if (browserAuthBusy || inFlightRef.current || !agreement.ready) return;
    if (agreement.missing) {
      setErrorState({
        message: t("luchikey.login.agreementNeeded"),
        kind: "agreement",
      });
      setAgreementAttention((n) => n + 1);
      return;
    }
    const trimmedEmail = email.trim();
    const trimmedCode = emailCode.trim();
    if (!trimmedEmail) {
      setErrorState({
        message: t("luchikey.login.emailNeeded"),
        kind: "submit",
      });
      emailInputRef.current?.focus();
      return;
    }
    if (!trimmedCode) {
      setErrorState({
        message: t("luchikey.emailCodeLogin.codeNeeded", {
          defaultValue: "请输入 6 位邮箱验证码",
        }),
        kind: "submit",
      });
      emailCodeInputRef.current?.focus();
      return;
    }
    if (!SIX_DIGIT_CODE.test(trimmedCode)) {
      setErrorState({
        message: t("luchikey.auth.emailCode.invalidCode"),
        kind: "submit",
      });
      emailCodeInputRef.current?.focus();
      return;
    }
    const trimmedInvite = createInviteCode.trim();
    const trimmedAff = affCodeFrom(createAffCode).trim();
    const bothCodes =
      Boolean(gatewaySettings?.invitationCodeEnabled) &&
      gatewaySettings?.lotteryAffiliateCompatEnabled === true;
    const showCreateReferral =
      Boolean(gatewaySettings?.affiliateEnabled) &&
      (!gatewaySettings?.invitationCodeEnabled || bothCodes);
    if (
      confirmCreate &&
      gatewaySettings?.invitationCodeEnabled &&
      !trimmedInvite
    ) {
      setErrorState({
        message: t("luchikey.auth.register.invitationRequired"),
        kind: "submit",
      });
      inviteInputRef.current?.focus();
      return;
    }
    if (
      confirmCreate &&
      showCreateReferral &&
      trimmedAff &&
      !affCodeShaped(trimmedAff)
    ) {
      const msg = t("luchikey.auth.register.affInvalid");
      setCreateAffError(msg);
      setErrorState({ message: msg, kind: "submit" });
      createAffInputRef.current?.focus();
      return;
    }
    setCreateAffError(null);
    inFlightRef.current = true;
    setSubmitting(true);
    setErrorState(null);
    setSubmitNetworkError(false);
    try {
      const outcome = await relayAccountApi.loginWithEmailCode({
        email: trimmedEmail,
        code: trimmedCode,
        ...(confirmCreate ? { confirmCreate: true } : {}),
        ...(confirmCreate && trimmedInvite
          ? { inviteCode: trimmedInvite }
          : {}),
        ...(confirmCreate && showCreateReferral && trimmedAff
          ? { affCode: trimmedAff }
          : {}),
        agreementAccepted: true,
      });
      if (!mountedRef.current) return;
      if (outcome.status === "needsCreateConfirmation") {
        setCreateConfirm({
          email: outcome.email,
          suggestedEmail: outcome.suggestedEmail,
        });
        return;
      }
      agreement.remember();
      setCreateConfirm(null);
      setCreateInviteCode("");
      setCreateAffCode("");
      if (outcome.status === "twoFactorRequired") {
        setTwoFactorEmail(outcome.emailMasked || trimmedEmail);
      } else if (outcome.createdAccount && onCreatedAccount) {
        onCreatedAccount(outcome.account);
      } else {
        if (outcome.createdAccount) {
          toast.success(
            t("luchikey.auth.emailCode.createdSignedIn", {
              email: outcome.account.user?.email ?? trimmedEmail,
            }),
          );
        }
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
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (externalCaptcha) return;
    if (loginMode === "emailCode") {
      await submitEmailCode(createConfirm !== null);
      return;
    }
    if (
      browserAuthBusy ||
      !agreement.ready ||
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
          setEmailCode("");
          setCodeSentTo(null);
          setCreateConfirm(null);
          setCreateAffError(null);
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

  const captchaField = (
    <div className="flex flex-col gap-1.5 [@media(max-height:860px)]:gap-1">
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
            "min-w-0 flex-1 uppercase tracking-[0.2em] placeholder:normal-case placeholder:tracking-normal [@media(max-height:860px)]:h-9",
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
          onRefresh={handleCaptchaRefreshClick}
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
                  data-testid="lk-login-captcha-auto-mirror"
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
  );

  return (
    <form
      className="flex flex-col gap-3 [@media(max-height:860px)]:gap-1.5"
      onSubmit={handleSubmit}
      noValidate
    >
      {emailCodeAllowed && (
        <SegmentedSwitch
          ariaLabel={t("luchikey.emailCodeLogin.tabsLabel", {
            defaultValue: "登录方式",
          })}
          value={loginMode}
          disabled={formBusy}
          fullWidth
          onChange={(next) => {
            setLoginMode(next);
            setErrorState(null);
            setCreateConfirm(null);
          }}
          options={[
            {
              value: "password",
              label: t("luchikey.emailCodeLogin.tabPassword", {
                defaultValue: "密码登录",
              }),
            },
            {
              value: "emailCode",
              label: t("luchikey.emailCodeLogin.tabEmailCode", {
                defaultValue: "邮箱验证码登录",
              }),
            },
          ]}
        />
      )}

      {externalCaptcha ? (
        <div
          data-testid="lk-external-captcha-notice"
          className="flex flex-col gap-2 rounded-[14px] bg-[var(--lk-fill)] px-3.5 py-3 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]"
        >
          <p className="m-0">
            {t("luchikey.auth.browserAuth.externalCaptchaNotice")}
          </p>
          <div className="flex items-center justify-end">
            <PillButton
              type="button"
              variant="link"
              size="sm"
              className="-me-2 h-auto px-2 py-0.5 text-[12.5px]"
              loading={forgotBusy}
              disabled={formBusy}
              onClick={askForgot}
            >
              {t("luchikey.login.forgot")}
            </PillButton>
          </div>
          {forgotClosed && forgotAsked && (
            <InlineNote icon={Info}>
              {t("luchikey.accountErrors.passwordResetDisabled")}
            </InlineNote>
          )}
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-1.5 [@media(max-height:860px)]:gap-1">
            <Label htmlFor={ids.email} className={FIELD_LABEL_CLASS}>
              {t("luchikey.login.email")}
            </Label>
            <Input
              ref={emailInputRef}
              id={ids.email}
              type="email"
              autoComplete="username"
              autoFocus={!prefilled}
              readOnly={formBusy}
              className={cn(FIELD_CLASS, "[@media(max-height:860px)]:h-9")}
              placeholder={t("luchikey.login.emailPlaceholder")}
              value={email}
              onChange={(event) => {
                const nextEmail = event.target.value;
                setEmail(nextEmail);
                onEmailChange?.(nextEmail);
                setCreateConfirm(null);
                setCodeSentTo((sent) =>
                  sent === nextEmail.trim() ? sent : null,
                );
                if (
                  codeCooldownEmail !== null &&
                  nextEmail.trim().toLowerCase() !== codeCooldownEmail
                ) {
                  setCodeCooldownEmail(null);
                  codeCooldown.reset();
                }
              }}
            />
            {emailTypoSuggestion && (
              <div
                data-testid="lk-email-typo-suggestion"
                className="flex flex-wrap items-center gap-1.5 text-[12px] leading-4 text-[var(--lk-status-warn-fg)]"
              >
                <span>{t("luchikey.auth.emailCode.typoSuggestion")}</span>
                <PillButton
                  type="button"
                  size="sm"
                  variant="link"
                  disabled={formBusy}
                  className="h-auto p-0 text-[12px]"
                  onClick={() => {
                    setEmail(emailTypoSuggestion);
                    onEmailChange?.(emailTypoSuggestion);
                    setCodeSentTo(null);
                    setCreateConfirm(null);
                    emailInputRef.current?.focus();
                  }}
                >
                  {t("luchikey.emailCodeLogin.useSuggested", {
                    email: emailTypoSuggestion,
                    defaultValue: `改用 ${emailTypoSuggestion}`,
                  })}
                </PillButton>
              </div>
            )}
          </div>

          {loginMode === "emailCode" ? (
            <div className="flex flex-col gap-1.5">
              {/* 图形验证码放在发送按钮上方，60 秒发送冷却期间隐藏（对齐网页版 5b70a7133） */}
              {!inCodeCooldown && captchaField}
              <Label htmlFor={ids.emailCode} className={FIELD_LABEL_CLASS}>
                {t("luchikey.emailCodeLogin.codeLabel", {
                  defaultValue: "邮箱验证码",
                })}
              </Label>
              <div className="flex gap-2">
                <CodeInput
                  ref={emailCodeInputRef}
                  id={ids.emailCode}
                  compact
                  disabled={formBusy}
                  className="min-w-0 flex-1 placeholder:font-sans placeholder:tracking-normal"
                  placeholder={t("luchikey.emailCodeLogin.codePlaceholder", {
                    defaultValue: "输入 6 位验证码",
                  })}
                  value={emailCode}
                  onValueChange={(digits) => {
                    setEmailCode(digits);
                    setCreateConfirm(null);
                  }}
                />
                <SendCodeButton
                  resetKey={email.trim().toLowerCase()}
                  remaining={inCodeCooldown ? codeCooldown.remaining : 0}
                  sentOnce={
                    codeSentTo !== null &&
                    codeSentTo.trim().toLowerCase() ===
                      email.trim().toLowerCase()
                  }
                  className="h-10"
                  disabled={
                    formBusy ||
                    !emailReady ||
                    !captchaReady ||
                    !trimmedCaptchaAnswer
                  }
                  onSend={sendLoginCode}
                  onError={(err) => {
                    if (err instanceof CaptchaNeededError) {
                      setErrorState({
                        message: t("luchikey.login.captchaNeeded"),
                        kind: "submit",
                      });
                      captchaInputRef.current?.focus();
                      return;
                    }
                    setErrorState({
                      message: relayErrorMessage(t, err),
                      kind: "request",
                    });
                    if (isRelayError(err) && err.kind === "rateLimited") {
                      setCodeCooldownEmail(email.trim().toLowerCase());
                      codeCooldown.start(err.retryAfter ?? 60);
                      setCaptchaAnswer("");
                      return;
                    }
                    const captchaNotReached =
                      !isRelayError(err) ||
                      err.kind === "network" ||
                      err.kind === "timeout";
                    if (!captchaNotReached) {
                      refreshCaptcha();
                    }
                    if (isRelayError(err) && err.kind === "captchaInvalid") {
                      captchaInputRef.current?.focus();
                    }
                  }}
                />
              </div>
              {codeSentTo && (
                <p className="m-0 text-[12px] leading-4 text-[var(--lk-status-ok-fg)]">
                  {t("luchikey.emailCodeLogin.codeSent", {
                    email: codeSentTo,
                    defaultValue: `验证码已发送至 ${codeSentTo}，15 分钟内有效`,
                  })}
                </p>
              )}
              {createConfirm && (
                <div
                  role="status"
                  data-testid="lk-email-code-create-confirm"
                  className="flex flex-col gap-2 rounded-[14px] border border-[var(--lk-line)] bg-[var(--lk-fill)] p-3 text-[12.5px] leading-[18px]"
                >
                  <strong className="text-[var(--lk-ink-1)]">
                    {t("luchikey.emailCodeLogin.createConfirmTitle", {
                      defaultValue: "该邮箱尚未注册账号",
                    })}
                  </strong>
                  <p className="m-0 text-[var(--lk-ink-2)]">
                    {t("luchikey.emailCodeLogin.createConfirmDesc", {
                      email: createConfirm.email,
                      defaultValue: `确认使用 ${createConfirm.email} 创建新账号并直接登录吗？`,
                    })}
                  </p>
                  {createConfirm.suggestedEmail && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--lk-status-warn-fg)]">
                      <span>
                        {t("luchikey.emailCodeLogin.typoHint", {
                          defaultValue: "你是不是想输入",
                        })}
                      </span>
                      <PillButton
                        type="button"
                        size="sm"
                        variant="link"
                        disabled={formBusy}
                        className="h-auto p-0 text-[12px]"
                        onClick={() => {
                          const suggested = createConfirm.suggestedEmail ?? "";
                          setEmail(suggested);
                          onEmailChange?.(suggested);
                          setEmailCode("");
                          setCodeSentTo(null);
                          setCreateConfirm(null);
                          emailInputRef.current?.focus();
                        }}
                      >
                        {t("luchikey.emailCodeLogin.useSuggested", {
                          email: createConfirm.suggestedEmail,
                          defaultValue: `改用 ${createConfirm.suggestedEmail}`,
                        })}
                      </PillButton>
                    </div>
                  )}
                  {gatewaySettings?.invitationCodeEnabled && (
                    <div className="flex flex-col gap-1">
                      <Label
                        htmlFor={ids.inviteCode}
                        className={FIELD_LABEL_CLASS}
                      >
                        {t("luchikey.auth.register.invitationCode")}
                      </Label>
                      <Input
                        ref={inviteInputRef}
                        id={ids.inviteCode}
                        data-testid="lk-email-code-invite-input"
                        autoComplete="off"
                        spellCheck={false}
                        readOnly={formBusy}
                        className={cn(FIELD_CLASS, "h-9")}
                        placeholder={t(
                          "luchikey.auth.register.invitationPlaceholder",
                        )}
                        value={createInviteCode}
                        onChange={(event) =>
                          setCreateInviteCode(event.target.value)
                        }
                      />
                    </div>
                  )}
                  {gatewaySettings?.affiliateEnabled &&
                    (!gatewaySettings?.invitationCodeEnabled ||
                      gatewaySettings?.lotteryAffiliateCompatEnabled ===
                        true) && (
                      <ReferralField
                        ref={createAffInputRef}
                        value={createAffCode}
                        onValueChange={(next) => {
                          setCreateAffCode(next);
                          if (createAffError) setCreateAffError(null);
                        }}
                        error={createAffError ?? undefined}
                        disabled={formBusy}
                      />
                    )}
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <PillButton
                      type="submit"
                      size="sm"
                      loading={submitting}
                      disabled={!canSubmit}
                    >
                      {t("luchikey.emailCodeLogin.confirmCreate", {
                        defaultValue: "确认创建并登录",
                      })}
                    </PillButton>
                    <PillButton
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={formBusy}
                      onClick={() => {
                        setCreateConfirm(null);
                        setCreateAffError(null);
                        emailInputRef.current?.focus();
                      }}
                    >
                      {t("luchikey.emailCodeLogin.cancelCreate", {
                        defaultValue: "返回修改邮箱",
                      })}
                    </PillButton>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1.5 [@media(max-height:860px)]:gap-y-1">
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
                    readOnly={formBusy}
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
                  disabled={formBusy}
                  onClick={askForgot}
                >
                  {t("luchikey.login.forgot")}
                </PillButton>
                <div
                  aria-live="polite"
                  className="col-span-2 row-start-3 empty:hidden"
                >
                  {forgotClosed && forgotAsked && !nudging && (
                    <InlineNote icon={Info}>
                      {t("luchikey.accountErrors.passwordResetDisabled")}
                    </InlineNote>
                  )}
                </div>
              </div>

              {captchaField}
            </>
          )}
        </>
      )}

      {(() => {
        const agreementRecovery = {
          showAutoMirror: preferredOrigin !== null,
          mirrorSwitching,
          onSwitchMirrorAuto: () => void selectMirror(null),
          onOpenProxy,
        };
        return agreement.query.isError ? (
          <AgreementLoadFailed
            onRetry={handleAgreementRetry}
            recovery={agreementRecovery}
          />
        ) : (
          <AgreementGateField
            gate={agreement}
            disabled={formBusy}
            attention={agreementAttention}
            recovery={agreementRecovery}
            onAgreed={() =>
              setErrorState((prev) =>
                prev?.kind === "agreement" ? null : prev,
              )
            }
          />
        );
      })()}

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
          {submitNetworkError && (preferredOrigin !== null || onOpenProxy) && (
            <div className="flex flex-wrap items-center gap-1">
              {preferredOrigin !== null && (
                <PillButton
                  type="button"
                  variant="link"
                  size="sm"
                  data-testid="lk-login-submit-auto-mirror"
                  className="-ms-2 h-auto self-start px-2 py-0.5 text-[12.5px]"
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
                  className={cn(
                    "h-auto self-start px-2 py-0.5 text-[12.5px]",
                    preferredOrigin === null && "-ms-2",
                  )}
                  onClick={onOpenProxy}
                >
                  {t("luchikey.nav.checkProxy")}
                </PillButton>
              )}
            </div>
          )}
        </div>
      )}
      {nudging && <ForgotNudge closed={forgotClosed} onForgot={askForgot} />}

      {!externalCaptcha &&
        !(loginMode === "emailCode" && createConfirm !== null) && (
          <PillButton
            type="submit"
            size="lg"
            fullWidth
            className="mt-1 [@media(max-height:860px)]:mt-0 [@media(max-height:860px)]:h-10"
            loading={submitting}
            disabled={!canSubmit}
          >
            {loginMode === "emailCode"
              ? submitting
                ? t("luchikey.emailCodeLogin.submitting", {
                    defaultValue: "登录中…",
                  })
                : t("luchikey.emailCodeLogin.submit", {
                    defaultValue: "验证码登录",
                  })
              : submitting
                ? t("luchikey.login.submitting")
                : t("luchikey.login.submit")}
          </PillButton>
        )}

      <BrowserAuthSection
        context="login"
        hideDivider={externalCaptcha}
        emphasizeCaptcha={externalCaptcha}
        preferSwitchAccountHint={preferSwitchAccountHint}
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
