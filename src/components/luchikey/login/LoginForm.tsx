import { useEffect, useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Eye, EyeOff, KeyRound } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  IconCircleButton,
  PillButton,
} from "@/components/luchikey/kit";
import {
  isRelayError,
  relayAccountApi,
  type RelayAccountStatus,
} from "@/lib/api/relayAccount";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { relayQueryKeys, useLoginAgreement } from "../account/queries";
import {
  AgreementField,
  AgreementLoadFailed,
  AgreementLoading,
  readAgreedRevision,
  storeAgreedRevision,
} from "./AgreementField";
import { CaptchaImage } from "./CaptchaImage";
import { FormAlert } from "./FormAlert";
import { TwoFactorStep } from "./TwoFactorStep";

/** 验证码到期前这么久就自动换一张 */
const CAPTCHA_RENEW_BEFORE_MS = 15_000;
/** 自动换验证码最快多久一次（网关给的有效期太短时不至于一直刷） */
const CAPTCHA_RENEW_MIN_MS = 5_000;
/** 密码错了这么多次后醒目提示「忘记密码」 */
const FORGOT_NUDGE_AFTER = 2;
/** 验证码答案最多多少个字符 */
const CAPTCHA_MAX_LENGTH = 16;

interface LoginFormProps {
  onSignedIn: (status: RelayAccountStatus) => void;
}

export function LoginForm({ onSignedIn }: LoginFormProps) {
  const { t } = useTranslation();
  const openConsole = useOpenRelayConsole();
  const ids = { email: useId(), password: useId(), captcha: useId() };

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [wrongPasswords, setWrongPasswords] = useState(0);
  const [twoFactorEmail, setTwoFactorEmail] = useState<string | null>(null);

  const agreementQuery = useLoginAgreement(true);
  const agreement = agreementQuery.data;
  const agreementRequired = agreement?.enabled === true;

  // 同意过这一版协议的直接勾上
  useEffect(() => {
    if (agreement?.enabled && readAgreedRevision() === agreement.revision) {
      setAgreed(true);
    }
  }, [agreement]);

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
  const refreshCaptcha = () => {
    setCaptchaAnswer("");
    void refetchCaptcha();
  };

  // 验证码 5 分钟过期：快到期时自动换一张，免得用户填完才发现过期。
  // 已经填的答案对应旧图，一起清掉
  useEffect(() => {
    if (!captcha?.expiresIn) return;
    const delay = Math.max(
      CAPTCHA_RENEW_MIN_MS,
      captcha.expiresIn * 1000 - CAPTCHA_RENEW_BEFORE_MS,
    );
    const timer = setTimeout(() => {
      setCaptchaAnswer("");
      void refetchCaptcha();
    }, delay);
    return () => clearTimeout(timer);
  }, [captcha, refetchCaptcha]);

  const canSubmit =
    !submitting &&
    !agreementQuery.isLoading &&
    !agreementQuery.isError &&
    captcha !== undefined;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!captcha) return;
    if (agreementRequired && !agreed) {
      setError(t("luchikey.login.agreementNeeded"));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const outcome = await relayAccountApi.login({
        email: email.trim(),
        password,
        captchaId: captcha.captchaId,
        captchaAnswer: captchaAnswer.trim(),
      });
      if (agreementRequired && agreement) {
        storeAgreedRevision(agreement.revision);
      }
      if (outcome.status === "twoFactorRequired") {
        setTwoFactorEmail(outcome.emailMasked || email.trim());
      } else {
        onSignedIn(outcome.account);
      }
    } catch (err) {
      setError(relayErrorMessage(t, err));
      if (isRelayError(err) && err.kind === "invalidCredentials") {
        setWrongPasswords((count) => count + 1);
      }
      // 验证码用一次就作废，不管为什么失败都换一张
      refreshCaptcha();
    } finally {
      setSubmitting(false);
    }
  };

  if (twoFactorEmail !== null) {
    return (
      <TwoFactorStep
        email={twoFactorEmail}
        onSignedIn={onSignedIn}
        onRestart={(message) => {
          setTwoFactorEmail(null);
          setPassword("");
          // 原来那张验证码已经用掉，回来会换一张新的
          setCaptchaAnswer("");
          setError(message);
        }}
      />
    );
  }

  const openForgot = () => void openConsole("forgotPassword");

  return (
    <form className="flex flex-col gap-3" onSubmit={handleSubmit} noValidate>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.email} className={FIELD_LABEL_CLASS}>
          {t("luchikey.login.email")}
        </Label>
        <Input
          id={ids.email}
          type="email"
          autoComplete="username"
          autoFocus
          className={FIELD_CLASS}
          placeholder={t("luchikey.login.emailPlaceholder")}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        {/* 「忘记密码」高 36 好点，上下负边距把它压进标签那一行的高度里 */}
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={ids.password} className={FIELD_LABEL_CLASS}>
            {t("luchikey.login.password")}
          </Label>
          <PillButton
            variant="link"
            className="-my-[9px] -me-4"
            onClick={openForgot}
          >
            {t("luchikey.login.forgot")}
          </PillButton>
        </div>
        <div className="relative">
          <Input
            id={ids.password}
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            className={cn(FIELD_CLASS, "pe-11")}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <span className="absolute inset-y-0 end-0.5 flex items-center">
            <IconCircleButton
              variant="ghost"
              icon={showPassword ? EyeOff : Eye}
              aria-label={
                showPassword
                  ? t("luchikey.login.hidePassword")
                  : t("luchikey.login.showPassword")
              }
              onClick={() => setShowPassword((value) => !value)}
            />
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.captcha} className={FIELD_LABEL_CLASS}>
          {t("luchikey.login.captcha")}
        </Label>
        <div className="flex gap-2">
          <Input
            id={ids.captcha}
            autoComplete="off"
            spellCheck={false}
            maxLength={CAPTCHA_MAX_LENGTH}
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
            onRefresh={refreshCaptcha}
          />
        </div>
      </div>

      {agreementQuery.isLoading ? (
        <AgreementLoading />
      ) : agreementQuery.isError ? (
        <AgreementLoadFailed onRetry={() => void agreementQuery.refetch()} />
      ) : agreement && agreementRequired ? (
        <AgreementField
          agreement={agreement}
          checked={agreed}
          disabled={submitting}
          onCheckedChange={(value) => {
            setAgreed(value);
            if (value) setError(null);
          }}
        />
      ) : null}

      {error && <FormAlert>{error}</FormAlert>}
      {wrongPasswords >= FORGOT_NUDGE_AFTER && (
        <ForgotNudge onForgot={openForgot} />
      )}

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

      <p className="text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
        {t("luchikey.login.oauthHint")}
      </p>
    </form>
  );
}

/** 密码连着输错后的提醒：再错会被暂时锁定，可以先去重设密码 */
function ForgotNudge({ onForgot }: { onForgot: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-start gap-2.5 rounded-[16px] bg-[var(--lk-notice-bg)] px-3 py-2.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
      <KeyRound
        aria-hidden="true"
        className="lk-icon mt-px h-4 w-4 shrink-0 text-[var(--lk-badge-amber-fg)]"
      />
      <p className="min-w-0">
        {t("luchikey.login.forgotNudge")}{" "}
        <button
          type="button"
          className="rounded-[6px] font-bold text-[var(--lk-link)] underline hover:text-[var(--lk-link-hover)]"
          onClick={onForgot}
        >
          {t("luchikey.login.forgot")}
        </button>
      </p>
    </div>
  );
}
