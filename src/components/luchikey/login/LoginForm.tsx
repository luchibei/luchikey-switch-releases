import { useEffect, useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Eye, EyeOff, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
  AgreementLoading,
  readAgreedRevision,
  storeAgreedRevision,
} from "./AgreementField";
import { TwoFactorStep } from "./TwoFactorStep";

/** 验证码到期前这么久就自动换一张 */
const CAPTCHA_RENEW_BEFORE_MS = 15_000;
/** 密码错了这么多次后醒目提示「忘记密码」 */
const FORGOT_NUDGE_AFTER = 2;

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
      5_000,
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

  return (
    <form className="space-y-4" onSubmit={handleSubmit} noValidate>
      <div className="space-y-1.5">
        <Label htmlFor={ids.email}>{t("luchikey.login.email")}</Label>
        <Input
          id={ids.email}
          type="email"
          autoComplete="username"
          autoFocus
          className="lk-input h-10"
          placeholder={t("luchikey.login.emailPlaceholder")}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor={ids.password}>{t("luchikey.login.password")}</Label>
          <button
            type="button"
            className="text-caption text-action-text hover:underline"
            onClick={() => void openConsole("forgotPassword")}
          >
            {t("luchikey.login.forgot")}
          </button>
        </div>
        <div className="relative">
          <Input
            id={ids.password}
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            className="lk-input h-10 pe-10"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <button
            type="button"
            className="absolute inset-y-0 end-0 flex w-10 items-center justify-center text-fg-3 hover:text-fg-1"
            aria-label={
              showPassword
                ? t("luchikey.login.hidePassword")
                : t("luchikey.login.showPassword")
            }
            onClick={() => setShowPassword((value) => !value)}
          >
            {showPassword ? (
              <EyeOff className="h-4 w-4" />
            ) : (
              <Eye className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={ids.captcha}>{t("luchikey.login.captcha")}</Label>
        <div className="flex gap-2">
          <Input
            id={ids.captcha}
            autoComplete="off"
            spellCheck={false}
            maxLength={16}
            className="lk-input h-10 flex-1 uppercase tracking-[0.2em]"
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
        <button
          type="button"
          className="text-caption text-danger hover:underline"
          onClick={() => void agreementQuery.refetch()}
        >
          {t("luchikey.login.agreementLoadFailed")}
        </button>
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

      {error && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}
      {wrongPasswords >= FORGOT_NUDGE_AFTER && (
        <p className="lk-notice px-3 py-2 text-caption">
          {t("luchikey.login.forgotNudge")}{" "}
          <button
            type="button"
            className="font-medium underline"
            onClick={() => void openConsole("forgotPassword")}
          >
            {t("luchikey.login.forgot")}
          </button>
        </p>
      )}

      <Button
        type="submit"
        className="lk-primary-button h-10 w-full rounded-xl"
        disabled={!canSubmit}
      >
        {submitting && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
        {submitting
          ? t("luchikey.login.submitting")
          : t("luchikey.login.submit")}
      </Button>

      <p className="text-caption text-fg-3">{t("luchikey.login.oauthHint")}</p>
      <div className="flex justify-center">
        <button
          type="button"
          className="text-caption text-action-text hover:underline"
          onClick={() => void openConsole("register")}
        >
          {t("luchikey.login.register")}
        </button>
      </div>
    </form>
  );
}

function CaptchaImage({
  imageDataUrl,
  loading,
  failed,
  onRefresh,
}: {
  imageDataUrl: string | undefined;
  loading: boolean;
  failed: boolean;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const label = failed
    ? t("luchikey.login.captchaFailed")
    : t("luchikey.login.captchaRefresh");
  return (
    <button
      type="button"
      onClick={onRefresh}
      aria-label={label}
      title={label}
      className={cn(
        "relative flex h-10 w-[120px] shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[var(--lk-input)]",
        failed && "text-caption text-danger",
      )}
    >
      {imageDataUrl && !failed ? (
        <img
          src={imageDataUrl}
          alt={t("luchikey.login.captcha")}
          draggable={false}
          className={cn("h-full w-full object-cover", loading && "opacity-40")}
        />
      ) : failed ? (
        <RefreshCw className="h-4 w-4" aria-hidden />
      ) : (
        <Loader2
          className="h-4 w-4 animate-spin text-fg-3"
          aria-label={t("luchikey.login.captchaLoading")}
        />
      )}
    </button>
  );
}
