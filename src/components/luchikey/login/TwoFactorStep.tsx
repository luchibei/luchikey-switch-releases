import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import { useMountedRef } from "@/hooks/useMountedRef";
import type { TFunction } from "i18next";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
  RoundBadge,
  isImeComposing,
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
/** 恢复码：8 个字母或数字，中间可以有一个短横（`XXXX-XXXX`） */
const RECOVERY_CODE_CHARS = 8;
const RECOVERY_INPUT_MAX = RECOVERY_CODE_CHARS + 1;

/**
 * 6 位验证码的大号输入框。字距会在最后一位后面也留一截，左边多补同样宽的内边距，数字才居中
 * （0.875rem 是 FIELD_CLASS 的 px-3.5）。
 */
const CODE_INPUT_CLASS =
  "lk-num h-14 ps-[calc(0.875rem_+_0.5em)] text-center font-mono text-[24px] font-semibold tracking-[0.5em]";

/** 恢复码框：等宽字、字距略宽，方便对着存下来的码一位一位核对 */
const RECOVERY_INPUT_CLASS =
  "lk-num h-12 text-center font-mono text-[18px] font-semibold tracking-[0.16em]";

type CodeMode = "totp" | "recovery";

/**
 * 恢复码框里只留字母、数字和一个短横，转成大写，最多 9 个字符（粘贴带进来的空格、换行去掉）。
 * 第二个短横也去掉：留着的话 9 个字符里凑不满 8 位，按钮一直点不了。
 */
function cleanRecoveryCode(raw: string): string {
  const kept = raw.toUpperCase().replace(/[^A-Z0-9-]/g, "");
  const dash = kept.indexOf("-");
  const oneDash =
    dash < 0
      ? kept
      : kept.slice(0, dash + 1) + kept.slice(dash + 1).replace(/-/g, "");
  return oneDash.slice(0, RECOVERY_INPUT_MAX);
}

/** 去掉短横后的字母和数字：满 8 个才能提交，也只发这 8 个（短横放错位置也不影响） */
function recoveryChars(value: string): string {
  return value.replace(/-/g, "");
}

/** 恢复码不对时网关回的是动态码的原因码：这里说成恢复码不对（或已经用过） */
function recoveryErrorMessage(t: TFunction, error: unknown): string {
  return isRelayError(error) && error.kind === "twoFactorInvalid"
    ? t("luchikey.twoFactor.login.recoveryInvalid")
    : relayErrorMessage(t, error);
}

interface TwoFactorStepProps {
  /** 网关给的打码邮箱 */
  email: string;
  onSignedIn: (status: RelayAccountStatus) => void;
  /** 这一步作废了（过期或用户点返回）：回到密码那一步，带上要显示的提示 */
  onRestart: (message: string | null) => void;
  onBusyChange?: (busy: boolean) => void;
}

/**
 * 两步验证：输入 6 位验证码，粘贴或输满 6 位自动提交。认证器不在手边时可以换成恢复码
 * （字母、数字和一个短横，输满 8 位后点按钮提交，不自动提交：恢复码每个只能用一次，别让输了
 * 一半的码被提交掉）。两种都走同一个登录接口。
 */
export function TwoFactorStep({
  email,
  onSignedIn,
  onRestart,
  onBusyChange,
}: TwoFactorStepProps) {
  const { t } = useTranslation();
  const codeId = useId();
  const titleId = useId();
  const errorId = useId();
  const [mode, setMode] = useState<CodeMode>("totp");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const mountedRef = useMountedRef();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(
    () => () => {
      onBusyChange?.(false);
    },
    [onBusyChange],
  );

  useEffect(() => {
    onBusyChange?.(submitting);
  }, [submitting, onBusyChange]);

  // 两步验证按 Esc 回到密码输入一步（有联系客服等弹窗打开或提交中时不触发）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        submitting ||
        event.key !== "Escape" ||
        event.defaultPrevented ||
        isImeComposing({ nativeEvent: event })
      ) {
        return;
      }
      if (
        document.querySelector('[role="dialog"], [role="alertdialog"]') !== null
      ) {
        return;
      }
      event.preventDefault();
      onRestart(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [submitting, onRestart]);
  const recovery = mode === "recovery";
  const ready = recovery
    ? recoveryChars(code).length === RECOVERY_CODE_CHARS
    : code.length === CODE_LENGTH;

  // 码错了：光标放回输入框直接接着输（动态码已清空；恢复码全选，改一两位或整个重输都行）
  useEffect(() => {
    if (!error) return;
    inputRef.current?.focus();
    if (recovery) inputRef.current?.select();
  }, [error, recovery]);

  const verify = async (value: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const outcome = await relayAccountApi.loginTwoFactor(value);
      if (!mountedRef.current) return;
      if (outcome.status === "signedIn") {
        onSignedIn(outcome.account);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (isRelayError(err) && err.kind === "twoFactorExpired") {
        onRestart(relayErrorMessage(t, err));
        return;
      }
      if (recovery) {
        setError(recoveryErrorMessage(t, err));
      } else {
        setError(relayErrorMessage(t, err));
        setCode("");
      }
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleTotpChange = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, CODE_LENGTH);
    setCode(digits);
    if (digits.length === CODE_LENGTH) void verify(digits);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) void verify(recovery ? recoveryChars(code) : code);
  };

  // 换方式：输了一半的码和出错提示都不留，焦点给新的输入框（它挂载时自动聚焦）
  const switchMode = () => {
    setMode(recovery ? "totp" : "recovery");
    setCode("");
    setError(null);
  };

  const fieldProps = {
    id: codeId,
    inputRef,
    value: code,
    readOnly: submitting,
    errorId: error ? errorId : undefined,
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
            {recovery
              ? t("luchikey.twoFactor.login.recoveryHint", { email })
              : t("luchikey.login.twoFactorHint", { email })}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        {recovery ? (
          <RecoveryCodeField
            {...fieldProps}
            onChange={(raw) => setCode(cleanRecoveryCode(raw))}
          />
        ) : (
          <TotpCodeField {...fieldProps} onChange={handleTotpChange} />
        )}
        <PillButton
          variant="link"
          size="sm"
          className="-me-3 self-end"
          disabled={submitting}
          onClick={switchMode}
        >
          {recovery
            ? t("luchikey.twoFactor.login.useTotp")
            : t("luchikey.twoFactor.login.useRecovery")}
        </PillButton>
      </div>

      {error && (
        <FormAlert
          id={errorId}
          contact={{
            topic: t("luchikey.contact.topics.twoFactor"),
            detail: error,
          }}
        >
          {error}
        </FormAlert>
      )}

      <PillButton
        type="submit"
        size="lg"
        fullWidth
        loading={submitting}
        disabled={!ready}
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

interface CodeFieldProps {
  id: string;
  inputRef: Ref<HTMLInputElement>;
  value: string;
  onChange: (raw: string) => void;
  /** 验证时只读不禁用：禁用会丢掉焦点，出错后要再点一下才能输 */
  readOnly: boolean;
  /** 出错提示的 id（有提示时） */
  errorId?: string;
}

/** 认证器上的 6 位动态码（和加恢复码之前一样） */
function TotpCodeField({
  id,
  inputRef,
  value,
  onChange,
  readOnly,
  errorId,
}: CodeFieldProps) {
  const { t } = useTranslation();
  return (
    <>
      <Label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {t("luchikey.login.twoFactorCode")}
      </Label>
      <Input
        id={id}
        autoFocus
        inputMode="numeric"
        autoComplete="one-time-code"
        className={cn(FIELD_CLASS, CODE_INPUT_CLASS)}
        ref={inputRef}
        value={value}
        aria-invalid={errorId ? true : undefined}
        aria-describedby={errorId}
        readOnly={readOnly}
        onChange={(event) => onChange(event.target.value)}
      />
    </>
  );
}

/** 恢复码：显示成大写，不让浏览器记、不自动填（每个只能用一次） */
function RecoveryCodeField({
  id,
  inputRef,
  value,
  onChange,
  readOnly,
  errorId,
}: CodeFieldProps) {
  const { t } = useTranslation();
  const hintId = useId();
  return (
    <>
      <Label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {t("luchikey.twoFactor.login.recoveryLabel")}
      </Label>
      <Input
        id={id}
        autoFocus
        autoComplete="off"
        spellCheck={false}
        placeholder={t("luchikey.twoFactor.login.recoveryPlaceholder")}
        className={cn(FIELD_CLASS, RECOVERY_INPUT_CLASS)}
        ref={inputRef}
        value={value}
        aria-invalid={errorId ? true : undefined}
        aria-describedby={errorId ? `${hintId} ${errorId}` : hintId}
        readOnly={readOnly}
        onChange={(event) => onChange(event.target.value)}
      />
      <p
        id={hintId}
        className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]"
      >
        {t("luchikey.twoFactor.login.recoveryFieldHint")}
      </p>
    </>
  );
}
