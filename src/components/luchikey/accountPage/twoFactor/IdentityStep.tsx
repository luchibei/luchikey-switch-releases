import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import { Label } from "@/components/ui/label";
import {
  CODE_DIGITS,
  CodeInput,
  DialogActions,
  FIELD_LABEL_CLASS,
  FormErrorAlert,
  PasswordInput,
  PillButton,
  SendCodeButton,
  type PillVariant,
} from "@/components/luchikey/kit";
import {
  totpApi,
  type TotpIdentity,
  type TotpVerifyMethod,
} from "@/lib/api/relayTotp";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../../account/queries";
import type { Profile } from "@/lib/api/relayProfile";
import { hasReason } from "./totpDialog";

/**
 * 验明身份的方式（邮箱验证码还是当前密码）不是秘密，可以进查询缓存；新鲜期是 0，每次打开
 * 对话框都重新问一次（站点可能刚开了或关了邮件验证）。
 */
const METHOD_QUERY_KEY = [...relayQueryKeys.all, "totp-method"] as const;

/** 这些错是填的东西不对：输入框标红（网络之类的错不标） */
const FIELD_REASONS = [
  "PASSWORD_INCORRECT",
  "PASSWORD_REQUIRED",
  "INVALID_VERIFY_CODE",
  "VERIFY_CODE_MAX_ATTEMPTS",
  "VERIFY_CODE_REQUIRED",
];

/** 验证码作废了：清空重输 */
const CODE_GONE_REASONS = ["INVALID_VERIFY_CODE", "VERIFY_CODE_MAX_ATTEMPTS"];

/**
 * 网关要的不是这一种（站点刚开了或关了邮件验证）：重新问一次方式，换成对的输入框
 */
const METHOD_CHANGED_REASONS = [
  "PASSWORD_REQUIRED",
  "VERIFY_CODE_REQUIRED",
  "EMAIL_VERIFY_NOT_ENABLED",
];

interface Failure {
  message: string;
  field: boolean;
}

function useTotpMethod() {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: METHOD_QUERY_KEY,
    queryFn: () => totpApi.method(),
    enabled: signedIn,
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: retryTransient,
  });
}

/** 填好了才有身份可交（邮箱验证码 6 位、密码不空） */
function identityFrom(
  method: TotpVerifyMethod | undefined,
  emailCode: string,
  password: string,
): TotpIdentity | null {
  if (method === "email") {
    return emailCode.length === CODE_DIGITS ? { emailCode } : null;
  }
  if (method === "password") return password ? { password } : null;
  return null;
}

function describedBy(...ids: (string | undefined)[]): string | undefined {
  return ids.filter(Boolean).join(" ") || undefined;
}

interface IdentityStepProps {
  /** 确认按钮上的字：下一步、确认关闭、生成新的恢复码 */
  submitLabel: string;
  submitVariant?: PillVariant;
  /** 拿验明的身份去做这件事；抛错时这一步显示原因（调用方自己处理掉的错不要抛） */
  onVerify: (identity: TotpIdentity) => Promise<void>;
  onCancel: () => void;
  /** 请求在路上：对话框这时不能关 */
  onBusyChange: (busy: boolean) => void;
  /** 表单上面的说明（关闭前的提醒、这次设置过期了） */
  lead?: ReactNode;
}

/**
 * 开启、关闭两步验证和重新生成恢复码之前，先验明身份：站点开了邮件验证的普通用户发邮箱验证码，
 * 其余的人输当前密码（网关说了算）。密码、验证码只在这一步的状态里，这一步一卸载就没了。
 */
export function IdentityStep({
  submitLabel,
  submitVariant,
  onVerify,
  onCancel,
  onBusyChange,
  lead,
}: IdentityStepProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { status, reportError } = useRelayAccount();
  const method = useTotpMethod();
  const errorId = useId();
  const [emailCode, setEmailCode] = useState("");
  const [password, setPassword] = useState("");
  const [sent, setSent] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const fieldRef = useRef<HTMLInputElement>(null);
  const identity = identityFrom(method.data, emailCode, password);

  // 出错后焦点回到输入框（作废的验证码已清空，密码全选），直接重输
  useEffect(() => {
    if (!failure) return;
    fieldRef.current?.focus();
    fieldRef.current?.select();
  }, [failure]);

  const fail = (error: unknown) => {
    reportError(error);
    if (!mountedRef.current) return;
    setFailure({
      message: relayErrorMessage(t, error),
      field: hasReason(error, ...FIELD_REASONS),
    });
    if (hasReason(error, ...METHOD_CHANGED_REASONS)) void method.refetch();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!identity || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    onBusyChange(true);
    setFailure(null);
    const target = captureProfileTarget(queryClient);
    try {
      await onVerify(identity);
    } catch (error) {
      if (!isSameSessionTarget(queryClient, target)) return;
      fail(error);
      if (mountedRef.current && hasReason(error, ...CODE_GONE_REASONS)) {
        setEmailCode("");
      }
    } finally {
      inFlight.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
        onBusyChange(false);
      }
    }
  };

  const sendCode = async (): Promise<number | void> => {
    setFailure(null);
    const target = captureProfileTarget(queryClient);
    const countdown = await totpApi.sendCode();
    if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
      return;
    }
    setSent(true);
    // 发出去了：光标放进输入框，收到邮件直接输
    fieldRef.current?.focus();
    return countdown;
  };

  const sendFailed = (error: unknown) => fail(error);

  const invalid = failure?.field === true;
  const failureId = failure ? errorId : undefined;

  const cachedProfile = queryClient.getQueryData<Profile>(
    relayQueryKeys.profile,
  );
  const resolvedEmail = cachedProfile
    ? cachedProfile.emailBound
      ? cachedProfile.email
      : cachedProfile.username
    : (status?.user?.email ?? "");

  return (
    <form
      className="flex min-h-0 flex-auto flex-col"
      noValidate
      onSubmit={(event) => void submit(event)}
    >
      <div className="min-h-0 flex-auto overflow-y-auto">
        <div className="flex flex-col gap-4 px-7 pb-2 pt-2">
          {lead}
          {method.data === "email" && (
            <EmailCodeField
              value={emailCode}
              onValueChange={(next) => {
                setEmailCode(next);
                if (failure) setFailure(null);
              }}
              email={resolvedEmail}
              sent={sent}
              inputRef={fieldRef}
              invalid={invalid}
              errorId={failureId}
              readOnly={submitting}
              onSend={sendCode}
              onSendError={sendFailed}
            />
          )}
          {method.data === "password" && (
            <PasswordField
              value={password}
              onValueChange={(next) => {
                setPassword(next);
                if (failure) setFailure(null);
              }}
              inputRef={fieldRef}
              invalid={invalid}
              errorId={failureId}
              readOnly={submitting}
            />
          )}
          {!method.data && (
            <MethodPending
              failed={method.isError}
              error={method.error}
              retrying={method.isFetching}
              onRetry={() => void method.refetch()}
            />
          )}
          {failure && (
            <div id={errorId}>
              <FormErrorAlert>{failure.message}</FormErrorAlert>
            </div>
          )}
        </div>
      </div>
      <DialogActions>
        <PillButton variant="muted" disabled={submitting} onClick={onCancel}>
          {t("luchikey.twoFactor.cancel")}
        </PillButton>
        <PillButton
          type="submit"
          variant={submitVariant}
          loading={submitting}
          disabled={!identity}
        >
          {submitLabel}
        </PillButton>
      </DialogActions>
    </form>
  );
}

interface FieldProps {
  value: string;
  onValueChange: (value: string) => void;
  inputRef: Ref<HTMLInputElement>;
  /** 填的东西不对：标红 */
  invalid: boolean;
  /** 出错提示的 id（有提示时） */
  errorId?: string;
  /** 请求在路上：只读不禁用（禁用会丢掉焦点） */
  readOnly: boolean;
}

/** 邮箱验证码：6 位数字 + 「发送验证码」（60 秒内只能发一次，按钮自己倒计时） */
function EmailCodeField({
  value,
  onValueChange,
  inputRef,
  invalid,
  errorId,
  readOnly,
  email,
  sent,
  onSend,
  onSendError,
}: FieldProps & {
  email: string;
  sent: boolean;
  onSend: () => Promise<number | void>;
  onSendError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const hintId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {t("luchikey.twoFactor.identity.emailLabel")}
      </Label>
      <div className="flex items-center gap-2">
        <CodeInput
          id={id}
          ref={inputRef}
          compact
          autoFocus
          className="min-w-0 flex-1"
          value={value}
          onValueChange={onValueChange}
          readOnly={readOnly}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy(hintId, errorId)}
        />
        <SendCodeButton
          onSend={onSend}
          onError={onSendError}
          disabled={readOnly}
        />
      </div>
      {/* 发出去以后这句话换成「已发到…」：polite，读屏念一遍 */}
      <p
        id={hintId}
        aria-live="polite"
        className="m-0 break-words text-[12px] leading-[17px] text-[var(--lk-ink-3)]"
      >
        {sent
          ? t("luchikey.twoFactor.identity.emailSent", { email })
          : t("luchikey.twoFactor.identity.emailHint", { email })}
      </p>
    </div>
  );
}

/** 当前密码（浏览器、密码管理器按 current-password 填） */
function PasswordField({
  value,
  onValueChange,
  inputRef,
  invalid,
  errorId,
  readOnly,
}: FieldProps) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {t("luchikey.twoFactor.identity.passwordLabel")}
      </Label>
      <PasswordInput
        id={id}
        ref={inputRef}
        autoFocus
        autoComplete="current-password"
        value={value}
        onValueChange={onValueChange}
        readOnly={readOnly}
        aria-invalid={invalid || undefined}
        aria-describedby={errorId}
      />
    </div>
  );
}

/** 还不知道用哪种方式：在问，或者没问到（可以重试） */
function MethodPending({
  failed,
  error,
  retrying,
  onRetry,
}: {
  failed: boolean;
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  if (!failed) {
    return (
      <p role="status" className="m-0 text-[13px] text-[var(--lk-ink-3)]">
        {t("luchikey.twoFactor.identity.methodLoading")}
      </p>
    );
  }
  return (
    <div className="flex flex-col items-start gap-2">
      <FormErrorAlert>
        {t("luchikey.twoFactor.identity.methodFailed", {
          reason: relayErrorMessage(t, error),
        })}
      </FormErrorAlert>
      <PillButton
        variant="outline"
        size="sm"
        icon={RotateCw}
        loading={retrying}
        onClick={onRetry}
      >
        {t("luchikey.twoFactor.identity.retry")}
      </PillButton>
    </div>
  );
}
