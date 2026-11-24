import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  isRelayError,
  relayAccountApi,
  type RelayAccountStatus,
} from "@/lib/api/relayAccount";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";

const CODE_LENGTH = 6;

interface TwoFactorStepProps {
  /** 网关给的打码邮箱 */
  email: string;
  onSignedIn: (status: RelayAccountStatus) => void;
  /** 这一步作废了（过期或用户点返回）：回到密码那一步，带上要显示的提示 */
  onRestart: (message: string | null) => void;
}

/** 两步验证：输入 6 位验证码；粘贴或输满 6 位自动提交。 */
export function TwoFactorStep({
  email,
  onSignedIn,
  onRestart,
}: TwoFactorStepProps) {
  const { t } = useTranslation();
  const codeId = useId();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // 验证码错了：清空后把光标放回输入框，直接接着输
  useEffect(() => {
    if (error) inputRef.current?.focus();
  }, [error]);

  const verify = async (value: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const outcome = await relayAccountApi.loginTwoFactor(value);
      if (outcome.status === "signedIn") {
        onSignedIn(outcome.account);
      }
    } catch (err) {
      if (isRelayError(err) && err.kind === "twoFactorExpired") {
        onRestart(relayErrorMessage(t, err));
        return;
      }
      setError(relayErrorMessage(t, err));
      setCode("");
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const handleChange = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, CODE_LENGTH);
    setCode(digits);
    if (digits.length === CODE_LENGTH) void verify(digits);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (code.length === CODE_LENGTH) void verify(code);
  };

  return (
    <form className="space-y-4" onSubmit={handleSubmit} noValidate>
      <div className="flex items-center gap-2 text-section font-semibold text-fg-1">
        <ShieldCheck className="h-5 w-5 text-action-text" aria-hidden />
        {t("luchikey.login.twoFactorTitle")}
      </div>
      <p className="text-body text-fg-2">
        {t("luchikey.login.twoFactorHint", { email })}
      </p>
      <div className="space-y-1.5">
        <Label htmlFor={codeId}>{t("luchikey.login.twoFactorCode")}</Label>
        <Input
          id={codeId}
          autoFocus
          inputMode="numeric"
          autoComplete="one-time-code"
          className="lk-input lk-num h-12 text-center text-[22px] tracking-[0.5em]"
          ref={inputRef}
          value={code}
          // 验证时只读不禁用：禁用会丢掉焦点，出错后要再点一下才能输
          readOnly={submitting}
          onChange={(event) => handleChange(event.target.value)}
        />
      </div>
      {error && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}
      <Button
        type="submit"
        className="lk-primary-button h-10 w-full rounded-xl"
        disabled={submitting || code.length !== CODE_LENGTH}
      >
        {submitting && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
        {t("luchikey.login.twoFactorSubmit")}
      </Button>
      <button
        type="button"
        className="inline-flex items-center gap-1 text-caption text-fg-3 hover:text-fg-1"
        disabled={submitting}
        onClick={() => onRestart(null)}
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
        {t("luchikey.login.back")}
      </button>
    </form>
  );
}
