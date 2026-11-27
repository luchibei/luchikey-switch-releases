import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  CODE_DIGITS,
  CodeInput,
  FIELD_LABEL_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { Label } from "@/components/ui/label";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  EMAIL_CODE_COOLDOWN_SECONDS,
  notifyEmailApi,
} from "@/lib/api/relayProfile";
import {
  captureProfileTarget,
  enqueueProfileWrite,
  isSameSessionTarget,
  isStaleProfileTargetError,
} from "../../account/accountQueries";
import { FieldError, describedBy } from "./NoteParts";
import {
  applyProfileChange,
  stopProfileRefetch,
  withVerifiedEmail,
} from "./profileCache";
import { useNotifyFailure } from "./useNotifyEmailActions";

/** 验证码本身不对：清掉框里的数字，重新输满 6 位时自动再验 */
const CODE_REJECTED_REASONS = new Set([
  "INVALID_VERIFY_CODE",
  "VERIFY_CODE_MAX_ATTEMPTS",
]);

interface CodeError {
  message: string;
  /** 是验证码本身的问题（验证码框标红） */
  onCode: boolean;
}

/**
 * 给通知邮箱发验证码、填码验证的状态（新加的邮箱、列表里还没验证的都用它）。
 * 验证码只在这个组件的状态里：验证成功或组件卸下（表单关掉）就没了，不进缓存、不进日志。
 */
export interface NotifyEmailCode {
  /** 验证码发到了哪个邮箱；还没发时 null */
  sentTo: string | null;
  code: string;
  error: CodeError | null;
  verifying: boolean;
  changeCode: (digits: string) => void;
  /** 给 SendCodeButton 的 onSend：发出去后回冷却的秒数 */
  send: (email: string) => Promise<number>;
  sendFailed: (error: unknown) => void;
  verify: (digits: string) => Promise<void>;
  /** 换一个邮箱：丢掉发过的验证码 */
  reset: () => void;
}

export function useNotifyEmailCode(
  onVerified: (email: string) => void,
): NotifyEmailCode {
  const queryClient = useQueryClient();
  const fail = useNotifyFailure();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<CodeError | null>(null);
  const [verifying, setVerifying] = useState(false);
  const inFlight = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const showFailure = (cause: unknown, onCode: boolean) => {
    if (!mountedRef.current) return;
    const message = fail(cause);
    setError(message === null ? null : { message, onCode });
  };

  const verify = async (digits: string) => {
    if (sentTo === null || inFlight.current || digits.length !== CODE_DIGITS) {
      return;
    }
    // 按发码时的邮箱验证：验证码是发给它的
    const email = sentTo;
    inFlight.current = true;
    setVerifying(true);
    setError(null);
    const target = captureProfileTarget(queryClient);
    try {
      await enqueueProfileWrite(
        queryClient,
        async () => {
          await stopProfileRefetch(queryClient);
          const updated = await notifyEmailApi.verify(email, digits);
          applyProfileChange(
            queryClient,
            updated,
            withVerifiedEmail(email),
            target,
          );
        },
        target,
      );
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      setCode("");
      setSentTo(null);
      onVerified(email);
    } catch (cause) {
      if (isStaleProfileTargetError(cause)) return;
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      const rejected =
        isRelayError(cause) &&
        cause.reason !== undefined &&
        CODE_REJECTED_REASONS.has(cause.reason);
      if (rejected) setCode("");
      showFailure(cause, rejected);
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setVerifying(false);
    }
  };

  return {
    sentTo,
    code,
    error,
    verifying,
    changeCode: (digits) => {
      setCode(digits);
      setError(null);
    },
    send: async (email) => {
      setError(null);
      const target = captureProfileTarget(queryClient);
      await notifyEmailApi.sendCode(email);
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return EMAIL_CODE_COOLDOWN_SECONDS;
      }
      setSentTo(email);
      setCode("");
      return EMAIL_CODE_COOLDOWN_SECONDS;
    },
    sendFailed: (cause) => showFailure(cause, false),
    verify,
    reset: () => {
      setSentTo(null);
      setCode("");
      setError(null);
    },
  };
}

/**
 * 发出验证码以后：6 位验证码框（输满自动验证）+「验证」按钮，下面一句发到了哪里；出错的原因
 * （发码、验证都算）在最下面。还没发、也没出错时什么都不画。
 */
export function EmailCodeEntry({ flow }: { flow: NotifyEmailCode }) {
  const { t } = useTranslation();
  const ids = { code: useId(), hint: useId(), error: useId() };
  const codeInput = useRef<HTMLInputElement>(null);
  const { sentTo, error } = flow;

  // 验证码发出去了：光标直接放进验证码框
  useEffect(() => {
    if (sentTo !== null) codeInput.current?.focus();
  }, [sentTo]);

  return (
    <>
      {sentTo !== null && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.code} className={FIELD_LABEL_CLASS}>
            {t("luchikey.notify.emails.codeLabel")}
          </Label>
          <div className="flex flex-wrap items-center gap-2">
            <CodeInput
              ref={codeInput}
              id={ids.code}
              compact
              className="w-[148px]"
              value={flow.code}
              readOnly={flow.verifying}
              aria-invalid={error?.onCode ? true : undefined}
              aria-describedby={describedBy(ids.hint, error && ids.error)}
              onValueChange={flow.changeCode}
              onComplete={(digits) => void flow.verify(digits)}
            />
            <PillButton
              loading={flow.verifying}
              disabled={flow.code.length !== CODE_DIGITS}
              onClick={() => void flow.verify(flow.code)}
            >
              {t("luchikey.notify.emails.verify")}
            </PillButton>
          </div>
          <p
            id={ids.hint}
            className="m-0 break-all text-[12px] leading-[17px] text-[var(--lk-ink-3)]"
          >
            {t("luchikey.notify.emails.codeSent", { email: sentTo })}
          </p>
        </div>
      )}
      {error && <FieldError id={ids.error}>{error.message}</FieldError>}
    </>
  );
}
