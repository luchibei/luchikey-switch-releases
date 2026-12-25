import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  focusManager,
  QueryClientContext,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Mail } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  isImeComposing,
  PillButton,
} from "@/components/luchikey/kit";
import { useMountedRef } from "@/hooks/useMountedRef";
import {
  isRelayError,
  relayAccountApi,
  type RelayCaptcha,
} from "@/lib/api/relayAccount";
import { authApi } from "@/lib/api/relayAuthPublic";
import { settingsApi } from "@/lib/api/settings";
import { relayConsoleUrl } from "@/lib/luchikey/console";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys, useGatewaySettings } from "../../account/queries";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import { useCooldown } from "../../account/useCooldown";
import { CaptchaImage } from "../../login/CaptchaImage";

/** 网关对同一个邮箱 30 秒内的重发不会真的发：按钮也等 30 秒，免得用户以为发了 */
const RESEND_WAIT_SECONDS = 30;
const CAPTCHA_RENEW_BEFORE_MS = 15_000;
const CAPTCHA_RENEW_MIN_MS = 5_000;
const CAPTCHA_MAX_LENGTH = 16;

function cleanCaptchaAnswer(typed: string): string {
  return typed.normalize("NFKC").replace(/\s+/g, "");
}

interface CaptchaState {
  captcha: RelayCaptcha | undefined;
  isFetching: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
}

interface ForgotCurrentPasswordLinkProps {
  email?: string;
  disabled?: boolean;
}

/**
 * 改密码 / 更换登录邮箱 / 删除通行密钥弹窗里的「忘记/重设密码」逃生口：
 * 通过邮箱验证码登录注册的账号由后端分配随机不可知密码，这里提供内联人机验证后发重设邮件
 * （开启外部人机验证或无邮箱时跳转网页）的入口。
 * 当站点明确关闭 `passwordResetEnabled === false` 时隐藏。
 */
export function ForgotCurrentPasswordLink(
  props: ForgotCurrentPasswordLinkProps,
) {
  const queryClient = useContext(QueryClientContext);
  if (!queryClient) {
    return (
      <ForgotCurrentPasswordInner
        {...props}
        queryClient={null}
        passwordResetEnabled
        externalCaptcha={false}
      />
    );
  }
  return (
    <ForgotCurrentPasswordWithSettings {...props} queryClient={queryClient} />
  );
}

function ForgotCurrentPasswordWithSettings(
  props: ForgotCurrentPasswordLinkProps & { queryClient: QueryClient },
) {
  const settings = useGatewaySettings().data;
  if (settings?.passwordResetEnabled === false) return null;
  return (
    <ForgotCurrentPasswordInner
      {...props}
      passwordResetEnabled
      externalCaptcha={settings?.externalCaptcha === true}
    />
  );
}

function ForgotCurrentCaptchaQuery({
  enabled,
  onState,
}: {
  enabled: boolean;
  onState: (state: CaptchaState) => void;
}) {
  const {
    data,
    isFetching,
    isError,
    error,
    refetch: queryRefetch,
  } = useQuery({
    queryKey: [...relayQueryKeys.all, "captcha", "forgot-current"],
    queryFn: () => relayAccountApi.captcha(),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    enabled,
  });
  const refetch = useCallback(() => {
    void queryRefetch();
  }, [queryRefetch]);

  useEffect(() => {
    onState({
      captcha: data,
      isFetching,
      isError,
      error,
      refetch,
    });
  }, [data, isFetching, isError, error, refetch, onState]);

  return null;
}

function ForgotCurrentCaptchaDirect({
  enabled,
  onState,
}: {
  enabled: boolean;
  onState: (state: CaptchaState) => void;
}) {
  const mountedRef = useMountedRef();
  const [nonce, setNonce] = useState(0);
  const requestIdRef = useRef(0);
  const [data, setData] = useState<RelayCaptcha | undefined>(undefined);
  const [isFetching, setIsFetching] = useState(false);
  const [isError, setIsError] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const refetch = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled) {
      requestIdRef.current += 1;
      setData(undefined);
      setIsFetching(false);
      setIsError(false);
      setError(null);
      return;
    }
    const reqId = ++requestIdRef.current;
    setIsFetching(true);
    setIsError(false);
    setError(null);
    void relayAccountApi
      .captcha()
      .then((next) => {
        if (!mountedRef.current || requestIdRef.current !== reqId) return;
        setData(next);
        setIsError(false);
        setError(null);
      })
      .catch((err) => {
        if (!mountedRef.current || requestIdRef.current !== reqId) return;
        setData(undefined);
        setIsError(true);
        setError(err);
      })
      .finally(() => {
        if (!mountedRef.current || requestIdRef.current !== reqId) return;
        setIsFetching(false);
      });
  }, [enabled, nonce, mountedRef]);

  useEffect(() => {
    onState({
      captcha: data,
      isFetching,
      isError,
      error,
      refetch,
    });
  }, [data, isFetching, isError, error, refetch, onState]);

  return null;
}

const EMPTY_CAPTCHA_STATE: CaptchaState = {
  captcha: undefined,
  isFetching: false,
  isError: false,
  error: null,
  refetch: () => undefined,
};

function ForgotCurrentPasswordInner({
  email = "",
  disabled = false,
  queryClient,
  passwordResetEnabled,
  externalCaptcha,
}: ForgotCurrentPasswordLinkProps & {
  queryClient: QueryClient | null;
  passwordResetEnabled: boolean;
  externalCaptcha: boolean;
}) {
  const { t } = useTranslation();
  const relay = useRelayAccount();
  const mountedRef = useMountedRef();
  const captchaId = useId();
  const inFlightRef = useRef(false);
  const emailGenRef = useRef(0);
  const prevEmailRef = useRef(email.trim());
  const captchaInputRef = useRef<HTMLInputElement>(null);
  const captchaExpiredWhileHiddenRef = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const [captchaState, setCaptchaState] =
    useState<CaptchaState>(EMPTY_CAPTCHA_STATE);
  const [sending, setSending] = useState(false);
  const [sentEmail, setSentEmail] = useState<string | null>(null);
  const [cooldownEmail, setCooldownEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { remaining, start } = useCooldown();

  const trimmedEmail = email.trim();
  const normalizedEmail = trimmedEmail.toLowerCase();
  const emailCooldown = remaining > 0 && normalizedEmail === cooldownEmail;
  const useWeb = externalCaptcha || !trimmedEmail;
  const origin = relay?.status?.effectiveOrigin ?? relay?.status?.host;
  const showCaptcha = !useWeb && expanded && !emailCooldown;

  // 邮箱属性变化时重置展开、验证码、错误与已发送提示，避免跨账号残留
  useEffect(() => {
    if (prevEmailRef.current === trimmedEmail) return;
    prevEmailRef.current = trimmedEmail;
    emailGenRef.current += 1;
    inFlightRef.current = false;
    captchaExpiredWhileHiddenRef.current = false;
    setExpanded(false);
    setCaptchaAnswer("");
    setSentEmail(null);
    setCooldownEmail(null);
    setError(null);
    setSending(false);
  }, [trimmedEmail]);

  const refreshCaptcha = useCallback(() => {
    captchaExpiredWhileHiddenRef.current = false;
    setCaptchaAnswer("");
    captchaState.refetch();
  }, [captchaState]);

  useEffect(() => {
    if (!showCaptcha) {
      captchaExpiredWhileHiddenRef.current = false;
      return;
    }
    const expiresIn = captchaState.captcha?.expiresIn;
    if (!expiresIn) return;
    const delay = Math.max(
      CAPTCHA_RENEW_MIN_MS,
      expiresIn * 1000 - CAPTCHA_RENEW_BEFORE_MS,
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
      captchaState.refetch();
    }, delay);
    return () => clearTimeout(timer);
  }, [
    showCaptcha,
    captchaState.captcha?.captchaId,
    captchaState.captcha?.expiresIn,
    captchaState.refetch,
  ]);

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
      captchaState.refetch();
    });
  }, [showCaptcha, captchaState.refetch]);

  useEffect(() => {
    if (showCaptcha) {
      captchaInputRef.current?.focus();
    }
  }, [showCaptcha]);

  if (!passwordResetEnabled) return null;

  const captchaBlocked =
    !captchaState.captcha || captchaState.isError || captchaState.isFetching;

  const handleTrigger = async () => {
    if (disabled || sending || inFlightRef.current) return;
    setError(null);
    if (useWeb) {
      const url = relayConsoleUrl("forgotPassword", origin);
      try {
        await settingsApi.openExternal(url);
      } catch {
        toast.error(t("luchikey.password.forgotCurrentOpenFailed", { url }));
      }
      return;
    }
    if (emailCooldown) return;
    setExpanded((prev) => !prev);
  };

  const handleSubmit = async () => {
    if (disabled || sending || inFlightRef.current || emailCooldown || useWeb) {
      return;
    }
    const trimmedCaptcha = cleanCaptchaAnswer(captchaAnswer);
    if (
      !captchaState.captcha ||
      captchaState.isError ||
      captchaState.isFetching
    ) {
      return;
    }
    if (!trimmedCaptcha) {
      setError(t("luchikey.login.captchaNeeded"));
      captchaInputRef.current?.focus();
      return;
    }
    const targetEmail = trimmedEmail;
    const targetKey = normalizedEmail;
    const emailGen = emailGenRef.current;
    const sessionTarget = queryClient
      ? captureProfileTarget(queryClient)
      : null;

    inFlightRef.current = true;
    setSending(true);
    setError(null);
    try {
      await authApi.forgotPassword(targetEmail, {
        captchaId: captchaState.captcha.captchaId,
        captchaAnswer: trimmedCaptcha,
      });
      if (
        !mountedRef.current ||
        emailGenRef.current !== emailGen ||
        (queryClient &&
          sessionTarget &&
          !isSameSessionTarget(queryClient, sessionTarget))
      ) {
        return;
      }
      setSentEmail(targetEmail);
      setCooldownEmail(targetKey);
      setCaptchaAnswer("");
      setExpanded(false);
      start(RESEND_WAIT_SECONDS);
      toast.success(
        t("luchikey.password.forgotCurrentSent", { email: targetEmail }),
      );
    } catch (err) {
      if (
        !mountedRef.current ||
        emailGenRef.current !== emailGen ||
        (queryClient &&
          sessionTarget &&
          !isSameSessionTarget(queryClient, sessionTarget))
      ) {
        return;
      }
      setError(
        t("luchikey.password.forgotCurrentFailed", {
          reason: relayErrorMessage(t, err),
        }),
      );
      if (isRelayError(err) && err.kind === "rateLimited") {
        setCooldownEmail(targetKey);
        setCaptchaAnswer("");
        setExpanded(false);
        start(err.retryAfter ?? RESEND_WAIT_SECONDS);
        return;
      }
      const captchaNotReached =
        !isRelayError(err) || err.kind === "network" || err.kind === "timeout";
      if (!captchaNotReached) {
        refreshCaptcha();
      }
      if (isRelayError(err) && err.kind === "captchaInvalid") {
        captchaInputRef.current?.focus();
      }
    } finally {
      if (emailGenRef.current === emailGen) {
        inFlightRef.current = false;
        if (mountedRef.current) setSending(false);
      }
    }
  };

  const handleCaptchaKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      void handleSubmit();
    }
  };

  const sendLabel = sending
    ? t("luchikey.password.forgotCurrentSending")
    : emailCooldown
      ? t("luchikey.code.resendIn", { n: remaining })
      : sentEmail
        ? t("luchikey.code.resend")
        : t("luchikey.password.forgotCurrentAction");

  return (
    <div
      data-testid="lk-forgot-password-hatch"
      className="flex flex-col gap-2 text-[12px] leading-4 text-[var(--lk-ink-3)]"
    >
      {queryClient ? (
        <ForgotCurrentCaptchaQuery
          enabled={showCaptcha}
          onState={setCaptchaState}
        />
      ) : (
        <ForgotCurrentCaptchaDirect
          enabled={showCaptcha}
          onState={setCaptchaState}
        />
      )}
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span>{t("luchikey.password.forgotCurrentHint")}</span>
        <PillButton
          type="button"
          variant="link"
          size="sm"
          icon={useWeb ? undefined : Mail}
          trailingIcon={useWeb ? ArrowUpRight : undefined}
          loading={sending && !showCaptcha}
          disabled={disabled || (!useWeb && emailCooldown)}
          className="h-auto p-0 text-[12px]"
          onClick={() => void handleTrigger()}
        >
          {useWeb ? t("luchikey.password.forgotCurrentWebAction") : sendLabel}
        </PillButton>
      </div>

      {showCaptcha && (
        <div
          data-testid="lk-forgot-password-captcha"
          className="lk-panel flex flex-col gap-2 rounded-[14px] p-3"
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={captchaId} className={FIELD_LABEL_CLASS}>
              {t("luchikey.login.captcha")}
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                ref={captchaInputRef}
                id={captchaId}
                autoComplete="off"
                spellCheck={false}
                maxLength={CAPTCHA_MAX_LENGTH}
                readOnly={sending || disabled}
                className={cn(
                  FIELD_CLASS,
                  "min-w-[140px] flex-1 uppercase tracking-[0.2em] placeholder:normal-case placeholder:tracking-normal",
                )}
                placeholder={t("luchikey.login.captchaPlaceholder")}
                value={captchaAnswer}
                onChange={(event) => setCaptchaAnswer(event.target.value)}
                onKeyDown={handleCaptchaKeyDown}
              />
              <CaptchaImage
                imageDataUrl={captchaState.captcha?.imageDataUrl}
                loading={captchaState.isFetching}
                failed={captchaState.isError}
                disabled={sending || disabled}
                onRefresh={refreshCaptcha}
              />
            </div>
            {!captchaState.isError && (
              <p className="m-0 text-end text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                {t("luchikey.login.captchaHint")}
              </p>
            )}
            {captchaState.isError && (
              <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-danger-fg)]">
                {relayErrorMessage(t, captchaState.error)}
              </p>
            )}
          </div>
          <div className="flex items-center justify-end gap-2">
            <PillButton
              type="button"
              variant="ghost"
              size="sm"
              disabled={sending}
              onClick={() => {
                setExpanded(false);
                setCaptchaAnswer("");
                setError(null);
              }}
            >
              {t("common.cancel", { defaultValue: "取消" })}
            </PillButton>
            <PillButton
              type="button"
              size="sm"
              icon={Mail}
              loading={sending}
              disabled={disabled || emailCooldown || captchaBlocked}
              onClick={() => void handleSubmit()}
            >
              <span className="lk-num">{sendLabel}</span>
            </PillButton>
          </div>
        </div>
      )}

      {sentEmail && (
        <p
          role="status"
          className="m-0 text-[12px] leading-4 text-[var(--lk-status-ok-fg)]"
        >
          {t("luchikey.password.forgotCurrentSent", { email: sentEmail })}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="m-0 text-[12px] leading-4 text-[var(--lk-danger-fg)]"
        >
          {error}
        </p>
      )}
    </div>
  );
}
