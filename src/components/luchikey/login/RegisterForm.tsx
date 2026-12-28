import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { focusManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogIn } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  CodeInput,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
  SendCodeButton,
} from "@/components/luchikey/kit";
import {
  isRelayError,
  relayAccountApi,
  type RelayAccountStatus,
} from "@/lib/api/relayAccount";
import { authApi } from "@/lib/api/relayAuthPublic";
import type { GatewaySettings } from "@/lib/api/relayUsage";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { relayQueryKeys } from "../account/queries";
import { useCooldown } from "../account/useCooldown";
import { useMirrorOriginSwitch } from "../shell/MirrorOriginMenu";
import { AgreementLoadFailed } from "./AgreementField";
import { AgreementGateField, useAgreementGate } from "./AgreementGate";
import { BrowserAuthSection } from "./BrowserAuthSection";
import { CaptchaImage } from "./CaptchaImage";
import { CheckedCodeField } from "./CheckedCodeField";
import { FieldNote, describedBy, type FieldNoteContent } from "./FieldNotes";
import { FormAlert } from "./FormAlert";
import { NewPasswordFields } from "./NewPasswordFields";
import { ReferralField, type InviteParams } from "./ReferralField";
import { WebRegisterHint } from "./WebRegisterHint";
import { emailProblem, normalizeSuffixes } from "./authRules";
import { emailMessage, suffixListText } from "./authMessages";
import {
  REGISTER_FIELD_ORDER,
  checkInvitationCode,
  checkPromoCode,
  invitationNote,
  promoNote,
  registerInput,
  registerProblems,
  type RegisterDraft,
  type RegisterErrors,
  type RegisterField,
} from "./registerChecks";
import { useCodeCheck } from "./useCodeCheck";

/** 网关拒绝且问题明确出在邮箱框本身：直接标到邮箱格下并把焦点放回去 */
const EMAIL_REASONS: ReadonlySet<string> = new Set([
  "EMAIL_EXISTS",
  "EMAIL_RESERVED",
  "EMAIL_BLOCKED",
  "EMAIL_SUFFIX_NOT_ALLOWED",
  "EMAIL_ALIAS_NOT_ALLOWED",
  "EMAIL_DISPOSABLE_NOT_ALLOWED",
  "EMAIL_DOMAIN_REGISTRATION_LIMIT",
  "INVALID_EMAIL",
]);

/** 网关说验证码错了、超次、或必须先填/发验证码：标到验证码格下并放回焦点 */
const CODE_REASONS: ReadonlySet<string> = new Set([
  "INVALID_VERIFY_CODE",
  "VERIFY_CODE_MAX_ATTEMPTS",
  "VERIFY_CODE_REQUIRED",
  "VERIFY_CODE_TOO_FREQUENT",
  "EMAIL_VERIFY_REQUIRED",
]);

/** 这两条说明手里填的那 6 位已经无效，清空重输 */
const CLEAR_CODE_REASONS: ReadonlySet<string> = new Set([
  "INVALID_VERIFY_CODE",
  "VERIFY_CODE_MAX_ATTEMPTS",
]);

const CAPTCHA_RENEW_BEFORE_MS = 15_000;
const CAPTCHA_RENEW_MIN_MS = 5_000;
const CAPTCHA_MAX_LENGTH = 16;

class CaptchaNeededError extends Error {
  constructor() {
    super("CAPTCHA_NEEDED");
  }
}

function cleanCaptchaAnswer(typed: string): string {
  return typed.normalize("NFKC").replace(/\s+/g, "");
}

export type RegisterSettings = Pick<
  GatewaySettings,
  | "emailVerifyEnabled"
  | "invitationCodeEnabled"
  | "promoCodeEnabled"
  | "affiliateEnabled"
  | "emailSuffixWhitelist"
> & {
  /**
   * 站点开了「域名限量注册」：白名单外的域名也能注册一个账号（网关判定），这时和网页版一样
   * 不在本机预检后缀。公开设置里还没有这一项时当没开。
   */
  emailDomainQuotaEnabled?: boolean;
  /** 邀请码和推荐人的邀请码可以一起用（网页版这时两个都给填） */
  lotteryAffiliateCompatEnabled?: boolean;
  /** 网页 GitHub / Google / QQ 及其他第三方注册开关 */
  githubOAuthEnabled?: boolean;
  googleOAuthEnabled?: boolean;
  qqOAuthEnabled?: boolean;
  otherOAuthProviders?: GatewaySettings["otherOAuthProviders"];
  oidcProviderName?: GatewaySettings["oidcProviderName"];
  passkeyEnabled?: boolean;
  externalCaptcha?: boolean;
};

interface RegisterFormProps {
  settings: RegisterSettings;
  initialEmail: string;
  onEmailChange: (email: string) => void;
  /** 注册成功（已经登录） */
  onRegistered: (status: RelayAccountStatus) => void;
  /** 邮箱注册过了：回登录页，邮箱带过去 */
  onSignIn: (email: string) => void;
  /** 正在提交注册：登录页锁住返回与「先不登录」 */
  onBusyChange?: (busy: boolean) => void;
  /** 打开代理设置（验证码加载失败时给用户切线/查代理入口） */
  onOpenProxy?: () => void;
}

interface FormError {
  message: string;
  /** 是「请先勾选协议」：勾上就清掉 */
  agreement?: boolean;
}

/**
 * 注册：邮箱、（站点要时）邮箱验证码、密码两遍、（站点要时）邀请码、优惠码、推荐人的邀请码、
 * 协议。验证码就在这一页发和填（网页版要先跳到另一页），密码只在这个组件里，离开就没了。
 * 成功后网关直接给登录（和登录一样记住登录）。
 */
export function RegisterForm({
  settings,
  initialEmail,
  onEmailChange,
  onRegistered,
  onSignIn,
  onBusyChange,
  onOpenProxy,
}: RegisterFormProps) {
  const { t, i18n } = useTranslation();
  const {
    preferredOrigin,
    switching: mirrorSwitching,
    selectMirror,
  } = useMirrorOriginSwitch();
  const ids = {
    email: useId(),
    emailNote: useId(),
    suffixes: useId(),
    code: useId(),
    codeNote: useId(),
    captcha: useId(),
  };
  const refs: Record<RegisterField, RefObject<HTMLInputElement>> = {
    email: useRef<HTMLInputElement>(null),
    code: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
    confirm: useRef<HTMLInputElement>(null),
    invitation: useRef<HTMLInputElement>(null),
    promo: useRef<HTMLInputElement>(null),
    aff: useRef<HTMLInputElement>(null),
  };
  const [draft, setDraft] = useState<RegisterDraft>(() => ({
    email: initialEmail,
    code: "",
    password: "",
    confirm: "",
    invitation: "",
    promo: "",
    aff: "",
  }));
  const [errors, setErrors] = useState<RegisterErrors>({});
  const [formError, setFormError] = useState<FormError | null>(null);
  const [emailExists, setEmailExists] = useState(false);
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [codeCooldownEmail, setCodeCooldownEmail] = useState<string | null>(
    null,
  );
  const codeCooldown = useCooldown();
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [browserAuthBusy, setBrowserAuthBusy] = useState(false);
  const formBusy = submitting || browserAuthBusy;
  const [agreementAttention, setAgreementAttention] = useState(0);
  const [promoFromLinkNotice, setPromoFromLinkNotice] = useState<string | null>(
    null,
  );
  const inFlight = useRef(false);
  const mountedRef = useRef(true);
  const emailRef = useRef(draft.email);
  emailRef.current = draft.email;
  const captchaInputRef = useRef<HTMLInputElement>(null);
  const pendingFocusRef = useRef<HTMLInputElement | null>(null);
  const queryClient = useQueryClient();
  const gate = useAgreementGate();
  const invitation = useCodeCheck(checkInvitationCode);
  const promo = useCodeCheck(checkPromoCode);
  const externalCaptcha = settings.externalCaptcha === true;
  const inCodeCooldown =
    codeCooldown.remaining > 0 &&
    draft.email.trim().toLowerCase() === codeCooldownEmail;
  const showCaptcha =
    !externalCaptcha && (!settings.emailVerifyEnabled || !inCodeCooldown);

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
    if (gate.query.isError) {
      void gate.query.refetch();
    }
    refetchErroredPublicSettings();
  };

  const handleAgreementRetry = () => {
    void gate.query.refetch();
    if (captchaQuery.isError) {
      refreshCaptcha();
    }
    refetchErroredPublicSettings();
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

  const captchaReady =
    captcha !== undefined && !captchaQuery.isError && !captchaQuery.isFetching;
  const trimmedCaptchaAnswer = cleanCaptchaAnswer(captchaAnswer);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  useEffect(() => {
    onBusyChange?.(formBusy);
  }, [formBusy, onBusyChange]);

  useEffect(() => {
    if (formBusy || !pendingFocusRef.current) return;
    const target = pendingFocusRef.current;
    pendingFocusRef.current = null;
    target.focus();
  }, [formBusy]);

  const focusField = (input: HTMLInputElement | null) => {
    if (!input) return;
    // 提交期间输入框处于 disabled，browser/jsdom 会忽略同步 focus()；等 submitting 解除后再补焦点
    if (input.disabled) {
      pendingFocusRef.current = input;
      return;
    }
    pendingFocusRef.current = null;
    input.focus();
  };

  const suffixes = settings.emailDomainQuotaEnabled
    ? []
    : normalizeSuffixes(settings.emailSuffixWhitelist);
  const emailReady = emailProblem(draft.email, suffixes) === null;
  // 站点开了邀请码时网页版也不给填推荐人的（两个「邀请码」放一起分不清），除非站点开了
  // 「同时享受」：这时两个都给填，并说明可以一起用
  const bothCodes =
    settings.invitationCodeEnabled &&
    settings.lotteryAffiliateCompatEnabled === true;
  const showReferral =
    settings.affiliateEnabled && (!settings.invitationCodeEnabled || bothCodes);

  const update = (field: RegisterField, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setErrors((current) =>
      current[field] ? { ...current, [field]: undefined } : current,
    );
  };

  const changeEmail = (value: string) => {
    update("email", value);
    setEmailExists(false);
    onEmailChange(value);
    // 验证码是发给原来那个邮箱的
    setCodeSentTo((sent) => (sent === value.trim() ? sent : null));
    if (
      codeCooldownEmail !== null &&
      value.trim().toLowerCase() !== codeCooldownEmail
    ) {
      setCodeCooldownEmail(null);
      codeCooldown.reset();
    }
  };

  // 离开邮箱框时就指出格式、后缀不对（发验证码的按钮要邮箱对了才能点）；本地没挑出毛病时不覆盖服务端报错
  const checkEmail = () => {
    if (!draft.email.trim()) return;
    const message = emailMessage(
      t,
      emailProblem(draft.email, suffixes),
      suffixes,
    );
    if (message) {
      setErrors((current) => ({ ...current, email: message }));
    }
  };

  const showError = (error: unknown, fromSendCode = false) => {
    if (error instanceof CaptchaNeededError) {
      setFormError({ message: t("luchikey.login.captchaNeeded") });
      focusField(captchaInputRef.current);
      return;
    }
    const reason = isRelayError(error) ? error.reason : undefined;
    const isCaptchaInvalid =
      isRelayError(error) && error.kind === "captchaInvalid";
    const captchaNotReached =
      !isRelayError(error) ||
      error.kind === "network" ||
      error.kind === "timeout";
    const needsCaptcha =
      !externalCaptcha && (fromSendCode || !settings.emailVerifyEnabled);
    if (
      needsCaptcha &&
      isRelayError(error) &&
      error.kind === "rateLimited" &&
      fromSendCode
    ) {
      setCodeCooldownEmail(draft.email.trim().toLowerCase());
      codeCooldown.start(error.retryAfter ?? 60);
      setCaptchaAnswer("");
    } else if (needsCaptcha && !captchaNotReached) {
      refreshCaptcha();
    }
    setEmailExists(false);
    if (reason && EMAIL_REASONS.has(reason)) {
      const exists = reason === "EMAIL_EXISTS";
      const message = exists
        ? t("luchikey.auth.register.emailExists")
        : relayErrorMessage(t, error);
      setFormError(null);
      setErrors((current) => ({ ...current, email: message }));
      setEmailExists(exists);
      focusField(refs.email.current);
      return;
    }
    if (reason && CODE_REASONS.has(reason)) {
      const message = relayErrorMessage(t, error);
      setFormError(null);
      if (CLEAR_CODE_REASONS.has(reason)) {
        update("code", "");
      }
      setErrors((current) => ({ ...current, code: message }));
      focusField(refs.code.current);
      return;
    }
    setFormError({ message: relayErrorMessage(t, error) });
    if (fromSendCode) {
      focusField(
        isCaptchaInvalid ? captchaInputRef.current : refs.email.current,
      );
    } else if (isCaptchaInvalid && !settings.emailVerifyEnabled) {
      focusField(captchaInputRef.current);
    }
  };

  const sendCode = async () => {
    const target = draft.email.trim();
    const targetKey = target.toLowerCase();
    const trimmedCaptcha = cleanCaptchaAnswer(captchaAnswer);
    if (!externalCaptcha && (!captcha || !trimmedCaptcha)) {
      focusField(captchaInputRef.current);
      throw new CaptchaNeededError();
    }
    setFormError(null);
    setEmailExists(false);
    setErrors((current) =>
      current.email || current.code
        ? { ...current, email: undefined, code: undefined }
        : current,
    );
    const { cooldownSeconds } = await authApi.sendVerifyCode(
      target,
      undefined,
      !externalCaptcha && captcha
        ? { captchaId: captcha.captchaId, captchaAnswer: trimmedCaptcha }
        : undefined,
    );
    if (!mountedRef.current) return cooldownSeconds;
    setCaptchaAnswer("");
    if (emailRef.current.trim().toLowerCase() === targetKey) {
      setCodeSentTo(target);
      setCodeCooldownEmail(targetKey);
      codeCooldown.start(cooldownSeconds);
      // 发送按钮倒计时中是禁用的，焦点不能留在那儿：放到验证码框，接着输
      focusField(refs.code.current);
    } else {
      refreshCaptcha();
    }
    return cooldownSeconds;
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current || browserAuthBusy) return;
    const problems = registerProblems(t, draft, {
      codeRequired: settings.emailVerifyEnabled,
      invitationRequired: settings.invitationCodeEnabled,
      suffixes,
      invitation: invitation.check,
      promo: promo.check,
    });
    setErrors(problems);
    const first = REGISTER_FIELD_ORDER.find((field) => problems[field]);
    if (first) {
      focusField(refs[first].current);
      return;
    }
    const needDirectCaptcha = !externalCaptcha && !settings.emailVerifyEnabled;
    const trimmedCaptcha = cleanCaptchaAnswer(captchaAnswer);
    if (needDirectCaptcha) {
      if (!captcha || captchaQuery.isError || captchaQuery.isFetching) return;
      if (!trimmedCaptcha) {
        setFormError({ message: t("luchikey.login.captchaNeeded") });
        focusField(captchaInputRef.current);
        return;
      }
    }
    if (gate.missing) {
      setFormError({
        message: t("luchikey.login.agreementNeeded"),
        agreement: true,
      });
      setAgreementAttention((n) => n + 1);
      return;
    }
    inFlight.current = true;
    pendingFocusRef.current = null;
    setSubmitting(true);
    setFormError(null);
    try {
      const outcome = await relayAccountApi.register({
        ...registerInput(draft, settings),
        ...(needDirectCaptcha && captcha
          ? { captchaId: captcha.captchaId, captchaAnswer: trimmedCaptcha }
          : {}),
      });
      if (!mountedRef.current) return;
      gate.remember();
      if (outcome.status === "signedIn") onRegistered(outcome.account);
      // 新注册的账号不会要两步验证；万一要了，回登录页正常登录一次
      else onSignIn(draft.email.trim());
    } catch (error) {
      if (!mountedRef.current) return;
      showError(error);
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const captchaField = (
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

  const codeNote: FieldNoteContent | null = errors.code
    ? { tone: "error", text: errors.code }
    : codeSentTo
      ? {
          tone: "ok",
          text: t("luchikey.auth.register.codeSent", { email: codeSentTo }),
        }
      : null;

  return (
    <form className="flex flex-col gap-3" onSubmit={handleSubmit} noValidate>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.email} className={FIELD_LABEL_CLASS}>
          {t("luchikey.login.email")}
        </Label>
        <Input
          ref={refs.email}
          id={ids.email}
          type="email"
          autoComplete="username"
          autoFocus
          disabled={formBusy}
          className={FIELD_CLASS}
          placeholder={t("luchikey.login.emailPlaceholder")}
          value={draft.email}
          aria-invalid={errors.email ? true : undefined}
          aria-describedby={describedBy(
            errors.email && ids.emailNote,
            suffixes.length > 0 && ids.suffixes,
          )}
          onChange={(event) => changeEmail(event.target.value)}
          onBlur={checkEmail}
        />
        <div aria-live="polite" className="empty:hidden">
          {errors.email && (
            <FieldNote id={ids.emailNote} tone="error">
              {errors.email}
            </FieldNote>
          )}
        </div>
        {emailExists && (
          <PillButton
            variant="soft"
            icon={LogIn}
            disabled={formBusy}
            className="self-start"
            onClick={() => onSignIn(draft.email.trim())}
          >
            {t("luchikey.auth.register.signIn")}
          </PillButton>
        )}
        {suffixes.length > 0 && (
          <FieldNote id={ids.suffixes}>
            {t("luchikey.auth.register.allowedSuffixes", {
              suffixes: suffixListText(t, suffixes),
            })}
          </FieldNote>
        )}
      </div>

      {settings.emailVerifyEnabled && (
        <div className="flex flex-col gap-1.5">
          {/* 图形验证码放在发送按钮上方，60 秒发送冷却期间隐藏（对齐网页版 5b70a7133） */}
          {showCaptcha && captchaField}
          <Label htmlFor={ids.code} className={FIELD_LABEL_CLASS}>
            {t("luchikey.auth.register.emailCode")}
          </Label>
          <div className="flex gap-2">
            <CodeInput
              ref={refs.code}
              id={ids.code}
              compact
              disabled={formBusy}
              className="min-w-0 flex-1 placeholder:font-sans placeholder:tracking-normal"
              placeholder={t("luchikey.auth.register.codePlaceholder")}
              value={draft.code}
              aria-invalid={errors.code ? true : undefined}
              aria-describedby={codeNote ? ids.codeNote : undefined}
              onValueChange={(digits) => update("code", digits)}
            />
            <SendCodeButton
              resetKey={draft.email.trim().toLowerCase()}
              className="h-10"
              disabled={
                formBusy ||
                !emailReady ||
                (!externalCaptcha && (!captchaReady || !trimmedCaptchaAnswer))
              }
              onSend={sendCode}
              onError={(error) => showError(error, true)}
            />
          </div>
          <div aria-live="polite" className="empty:hidden">
            {codeNote && (
              <FieldNote id={ids.codeNote} tone={codeNote.tone}>
                {codeNote.text}
              </FieldNote>
            )}
          </div>
        </div>
      )}

      <NewPasswordFields
        password={draft.password}
        confirm={draft.confirm}
        onPasswordChange={(value) => update("password", value)}
        onConfirmChange={(value) => update("confirm", value)}
        passwordLabel={t("luchikey.login.password")}
        confirmLabel={t("luchikey.auth.register.confirmPassword")}
        confirmPlaceholder={t("luchikey.auth.register.confirmPlaceholder")}
        passwordError={errors.password}
        confirmError={errors.confirm}
        passwordRef={refs.password}
        confirmRef={refs.confirm}
        disabled={formBusy}
      />

      {settings.invitationCodeEnabled && (
        <CheckedCodeField
          ref={refs.invitation}
          label={t("luchikey.auth.register.invitationCode")}
          placeholder={t("luchikey.auth.register.invitationPlaceholder")}
          value={draft.invitation}
          onValueChange={(value) => {
            update("invitation", value);
            invitation.reset();
          }}
          onBlur={() => void invitation.start(draft.invitation)}
          error={errors.invitation}
          note={invitationNote(t, invitation.check, draft.invitation)}
          disabled={formBusy}
        />
      )}

      {settings.promoCodeEnabled && (
        <CheckedCodeField
          ref={refs.promo}
          label={t("luchikey.auth.register.promoCode")}
          placeholder={t("luchikey.auth.register.promoPlaceholder")}
          value={draft.promo}
          onValueChange={(value) => {
            update("promo", value);
            promo.reset();
          }}
          onBlur={() => void promo.start(draft.promo)}
          error={errors.promo}
          note={promoNote(t, promo.check, draft.promo, i18n.language)}
          disabled={formBusy}
        />
      )}

      {showReferral && bothCodes && (
        <FieldNote>{t("luchikey.auth.register.affCompatHint")}</FieldNote>
      )}
      {showReferral && (
        <ReferralField
          ref={refs.aff}
          value={draft.aff}
          onValueChange={(value) => update("aff", value)}
          onInvite={(invite: InviteParams) => {
            if (
              invite.promo &&
              settings.promoCodeEnabled &&
              !draft.promo.trim()
            ) {
              update("promo", invite.promo);
              promo.start(invite.promo);
              setPromoFromLinkNotice(
                t("luchikey.auth.register.promoFromLink", {
                  code: invite.promo,
                }),
              );
            }
          }}
          promoNotice={promoFromLinkNotice}
          error={errors.aff}
          disabled={formBusy}
        />
      )}

      {!settings.emailVerifyEnabled && showCaptcha && captchaField}

      {(() => {
        const agreementRecovery = {
          showAutoMirror: preferredOrigin !== null,
          mirrorSwitching,
          onSwitchMirrorAuto: () => void selectMirror(null),
          onOpenProxy,
        };
        return gate.query.isError ? (
          <AgreementLoadFailed
            onRetry={handleAgreementRetry}
            recovery={agreementRecovery}
          />
        ) : (
          <AgreementGateField
            gate={gate}
            disabled={formBusy}
            attention={agreementAttention}
            recovery={agreementRecovery}
            onAgreed={() =>
              setFormError((current) => (current?.agreement ? null : current))
            }
          />
        );
      })()}

      {formError && (
        <FormAlert
          contact={
            formError.agreement
              ? undefined
              : {
                  topic: t("luchikey.contact.topics.register"),
                  detail: formError.message,
                }
          }
        >
          {formError.message}
        </FormAlert>
      )}

      <PillButton
        type="submit"
        size="lg"
        fullWidth
        className="mt-1"
        loading={submitting}
        disabled={
          formBusy ||
          !gate.ready ||
          (!externalCaptcha && !settings.emailVerifyEnabled && !captchaReady)
        }
      >
        {submitting
          ? t("luchikey.auth.register.submitting")
          : t("luchikey.auth.register.submit")}
      </PillButton>

      <BrowserAuthSection
        context="register"
        settings={settings}
        beforeStart={() => {
          if (!gate.ready) return false;
          if (gate.missing) {
            setFormError({
              message: t("luchikey.login.agreementNeeded"),
              agreement: true,
            });
            setAgreementAttention((n) => n + 1);
            return false;
          }
          return true;
        }}
        onSignedIn={(status) => {
          gate.remember();
          onRegistered(status);
        }}
        disabled={submitting || !gate.ready}
        onBusyChange={setBrowserAuthBusy}
      />

      {!(settings.githubOAuthEnabled || settings.googleOAuthEnabled) && (
        <WebRegisterHint
          githubOAuthEnabled={settings.githubOAuthEnabled}
          googleOAuthEnabled={settings.googleOAuthEnabled}
          affCode={draft.aff}
          promoCode={draft.promo}
          promoEnabled={settings.promoCodeEnabled}
          disabled={formBusy}
        />
      )}
    </form>
  );
}
