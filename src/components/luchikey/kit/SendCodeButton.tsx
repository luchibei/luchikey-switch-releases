import { forwardRef, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Send } from "lucide-react";
import { isRelayError } from "@/lib/api/relayAccount";
import { useCooldown } from "../account/useCooldown";
import { PillButton, type PillSize, type PillVariant } from "./PillButton";

/** 网关没说要等多久时，按 60 秒算（各处邮件验证码的冷却都是 60 秒） */
const DEFAULT_COOLDOWN_SECONDS = 60;

interface SendCodeButtonProps {
  /**
   * 发验证码。回一个数（秒）时按它倒计时，否则按 60 秒。出错时抛出（调用方在 `onError` 里提示）；
   * 网关说「发得太频繁」时也按它给的等待时间倒计时。
   */
  onSend: () => Promise<number | void>;
  onError?: (error: unknown) => void;
  /** 邮箱还没填好之类：不能发 */
  disabled?: boolean;
  /** 这个值一变（例如切换/修改了收件邮箱），清掉上一个邮箱的倒计时 */
  resetKey?: string;
  /** 可选受控倒计时秒数（传入时作为单一数据源，避免重挂载后父子倒计时不同步） */
  remaining?: number;
  /** 可选受控「已发送过一次」标记（配合受控 `remaining` 使用） */
  sentOnce?: boolean;
  variant?: PillVariant;
  size?: PillSize;
  className?: string;
}

/**
 * 「发送验证码」按钮：发出去以后变成「N 秒后重发」，倒计时完变「重新发送」。发的过程中转圈、
 * 不能连点（发验证码的接口没有人机验证，别让用户连发）。
 */
export const SendCodeButton = forwardRef<
  HTMLButtonElement,
  SendCodeButtonProps
>(function SendCodeButton(
  {
    onSend,
    onError,
    disabled,
    resetKey,
    remaining: controlledRemaining,
    sentOnce: controlledSentOnce,
    variant = "soft",
    size = "md",
    className,
  },
  ref,
) {
  const { t } = useTranslation();
  const internalCooldown = useCooldown();
  const isControlled = controlledRemaining !== undefined;
  const remaining = isControlled
    ? Math.max(0, controlledRemaining)
    : internalCooldown.remaining;
  const [sending, setSending] = useState(false);
  const [internalSentOnce, setInternalSentOnce] = useState(false);
  const sentOnce =
    controlledSentOnce !== undefined ? controlledSentOnce : internalSentOnce;
  const inFlight = useRef(false);
  const requestGen = useRef(0);
  const prevResetKey = useRef(resetKey);

  useEffect(() => {
    if (prevResetKey.current === resetKey) return;
    prevResetKey.current = resetKey;
    requestGen.current += 1;
    inFlight.current = false;
    setSending(false);
    setInternalSentOnce(false);
    internalCooldown.reset();
  }, [resetKey, internalCooldown.reset]);

  useEffect(
    () => () => {
      requestGen.current += 1;
    },
    [],
  );

  const send = async () => {
    if (inFlight.current) return;
    const gen = requestGen.current;
    inFlight.current = true;
    setSending(true);
    try {
      const seconds = await onSend();
      if (requestGen.current !== gen) return;
      setInternalSentOnce(true);
      if (!isControlled) {
        internalCooldown.start(
          typeof seconds === "number" && seconds > 0
            ? seconds
            : DEFAULT_COOLDOWN_SECONDS,
        );
      }
    } catch (error) {
      if (requestGen.current !== gen) return;
      if (
        !isControlled &&
        isRelayError(error) &&
        error.kind === "rateLimited"
      ) {
        internalCooldown.start(error.retryAfter ?? DEFAULT_COOLDOWN_SECONDS);
      }
      onError?.(error);
    } finally {
      if (requestGen.current === gen) {
        inFlight.current = false;
        setSending(false);
      }
    }
  };

  const label =
    remaining > 0
      ? t("luchikey.code.resendIn", { n: remaining })
      : sentOnce
        ? t("luchikey.code.resend")
        : t("luchikey.code.send");

  return (
    <PillButton
      ref={ref}
      variant={variant}
      size={size}
      icon={Send}
      loading={sending}
      disabled={disabled || sending || remaining > 0}
      className={className}
      onClick={() => void send()}
    >
      <span className="lk-num">{label}</span>
    </PillButton>
  );
});
