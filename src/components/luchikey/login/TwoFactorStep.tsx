import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
  RoundBadge,
} from "@/components/luchikey/kit";
import {
  isRelayError,
  relayAccountApi,
  type RelayAccountStatus,
} from "@/lib/api/relayAccount";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { FormAlert } from "./FormAlert";

const CODE_LENGTH = 6;

/**
 * 6 位验证码的大号输入框。字距会在最后一位后面也留一截，左边多补同样宽的内边距，数字才居中
 * （0.875rem 是 FIELD_CLASS 的 px-3.5）。
 */
const CODE_INPUT_CLASS =
  "lk-num h-14 ps-[calc(0.875rem_+_0.5em)] text-center font-mono text-[24px] font-semibold tracking-[0.5em]";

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
  const titleId = useId();
  const errorId = useId();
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
    <form
      className="flex flex-col gap-4"
      onSubmit={handleSubmit}
      aria-labelledby={titleId}
      noValidate
    >
      <div className="flex items-start gap-3">
        <RoundBadge tone="blue" size={40} icon={ShieldCheck} />
        <div className="min-w-0">
          <h2
            id={titleId}
            className="text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]"
          >
            {t("luchikey.login.twoFactorTitle")}
          </h2>
          <p className="mt-0.5 break-words text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
            {t("luchikey.login.twoFactorHint", { email })}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={codeId} className={FIELD_LABEL_CLASS}>
          {t("luchikey.login.twoFactorCode")}
        </Label>
        <Input
          id={codeId}
          autoFocus
          inputMode="numeric"
          autoComplete="one-time-code"
          className={cn(FIELD_CLASS, CODE_INPUT_CLASS)}
          ref={inputRef}
          value={code}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          // 验证时只读不禁用：禁用会丢掉焦点，出错后要再点一下才能输
          readOnly={submitting}
          onChange={(event) => handleChange(event.target.value)}
        />
      </div>

      {error && <FormAlert id={errorId}>{error}</FormAlert>}

      <PillButton
        type="submit"
        size="lg"
        fullWidth
        loading={submitting}
        disabled={code.length !== CODE_LENGTH}
      >
        {t("luchikey.login.twoFactorSubmit")}
      </PillButton>
      <PillButton
        variant="ghost"
        icon={ArrowLeft}
        className="-ms-3 self-start"
        disabled={submitting}
        onClick={() => onRestart(null)}
      >
        {t("luchikey.login.back")}
      </PillButton>
    </form>
  );
}
