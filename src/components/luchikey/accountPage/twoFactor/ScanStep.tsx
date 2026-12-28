import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Label } from "@/components/ui/label";
import {
  CODE_DIGITS,
  CodeInput,
  DialogActions,
  FIELD_LABEL_CLASS,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import { totpApi, type TotpSetup } from "@/lib/api/relayTotp";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { useRelayErrorReporter } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { ManualEntry } from "./ManualEntry";
import { brandedOtpauthUrl, formatCountdown, otpauthAccount } from "./otpauth";
import { SecretQr } from "./SecretQr";
import { hasReason, isWrongTotpCode } from "./totpDialog";
import { useSecondsLeft } from "./useSecondsLeft";

/** 最后一分钟倒计时标黄 */
const COUNTDOWN_WARN_SECONDS = 60;

interface ScanStepProps {
  setup: TotpSetup;
  /** 这次设置什么时候失效（`Date.now()` 的毫秒数） */
  expiresAt: number;
  email: string;
  /** 开启成功：网关回的恢复码（只给这一次） */
  onEnabled: (codes: string[]) => void;
  /** 倒计时到了，或网关说这次设置已经失效 */
  onExpired: () => void;
  /** 网关说两步验证已经开着了（在别处开的） */
  onAlreadyEnabled: (error: unknown) => void;
  onCancel: () => void;
  onBusyChange: (busy: boolean) => void;
}

/**
 * 扫码并确认：二维码、手动添加的密钥、还剩多久，下面输认证器上的 6 位动态码（输满自动提交）。
 * 码错了清空、焦点回到输入框接着输。倒计时到了回到验明身份那一步；正在验证时先等结果
 * （网关可能已经开启了，恢复码不能丢）。
 */
export function ScanStep({
  setup,
  expiresAt,
  email,
  onEnabled,
  onExpired,
  onAlreadyEnabled,
  onCancel,
  onBusyChange,
}: ScanStepProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const codeId = useId();
  const errorId = useId();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const inputRef = useRef<HTMLInputElement>(null);
  const secondsLeft = useSecondsLeft(expiresAt);
  const account = otpauthAccount(setup.otpauthUrl, email);
  const qrText = useMemo(
    () => brandedOtpauthUrl(setup.otpauthUrl, account),
    [setup.otpauthUrl, account],
  );

  useEffect(() => {
    if (error) inputRef.current?.focus();
  }, [error]);

  useEffect(() => {
    if (secondsLeft === 0 && !submitting) onExpired();
  }, [secondsLeft, submitting, onExpired]);

  const enable = async (value: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    onBusyChange(true);
    setError(null);
    const target = captureProfileTarget(queryClient);
    try {
      const codes = await totpApi.enable(value, setup.setupToken);
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      onEnabled(codes);
    } catch (err) {
      if (!isSameSessionTarget(queryClient, target)) return;
      reportError(err);
      if (!mountedRef.current) return;
      if (hasReason(err, "TOTP_SETUP_EXPIRED")) {
        onExpired();
      } else if (hasReason(err, "TOTP_ALREADY_ENABLED", "TOTP_NOT_ENABLED")) {
        onAlreadyEnabled(err);
      } else {
        setError(relayErrorMessage(t, err));
        if (isWrongTotpCode(err)) setCode("");
      }
    } finally {
      inFlight.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
        onBusyChange(false);
      }
    }
  };

  return (
    <form
      className="flex min-h-0 flex-auto flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (code.length === CODE_DIGITS) void enable(code);
      }}
    >
      <div className="min-h-0 flex-auto overflow-y-auto">
        <div className="flex flex-col gap-5 px-7 pb-2 pt-2">
          <div className="flex flex-wrap items-start gap-5">
            <SecretQr
              text={qrText}
              label={t("luchikey.twoFactor.setup.qrLabel")}
              failedText={t("luchikey.twoFactor.setup.qrFailed")}
            />
            <ManualEntry account={account} secret={setup.secret} />
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <Label htmlFor={codeId} className={FIELD_LABEL_CLASS}>
                {t("luchikey.twoFactor.setup.codeLabel")}
              </Label>
              <span
                role="timer"
                className={cn(
                  "lk-num text-[12px] font-semibold",
                  secondsLeft <= COUNTDOWN_WARN_SECONDS
                    ? "text-[var(--lk-status-warn-fg)]"
                    : "text-[var(--lk-ink-3)]",
                )}
              >
                {t("luchikey.twoFactor.setup.countdown", {
                  time: formatCountdown(secondsLeft),
                })}
              </span>
            </div>
            <CodeInput
              id={codeId}
              ref={inputRef}
              autoFocus
              value={code}
              onValueChange={(next) => {
                setCode(next);
                if (error) setError(null);
              }}
              onComplete={(digits) => void enable(digits)}
              // 验证时只读不禁用：禁用会丢掉焦点，码错了还要再点一下才能输
              readOnly={submitting}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
            />
            {error && (
              <div id={errorId}>
                <FormErrorAlert>{error}</FormErrorAlert>
              </div>
            )}
          </div>
        </div>
      </div>
      <DialogActions>
        <PillButton variant="muted" disabled={submitting} onClick={onCancel}>
          {t("luchikey.twoFactor.cancel")}
        </PillButton>
        <PillButton
          type="submit"
          loading={submitting}
          disabled={code.length !== CODE_DIGITS}
        >
          {t("luchikey.twoFactor.setup.submit")}
        </PillButton>
      </DialogActions>
    </form>
  );
}
