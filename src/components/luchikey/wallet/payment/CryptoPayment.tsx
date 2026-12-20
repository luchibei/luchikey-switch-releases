import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import {
  FIELD_CLASS,
  FormErrorAlert,
  IconCircleButton,
  PillButton,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import { paymentApi, type CreatedOrder } from "@/lib/api/relayPayment";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { QrCode } from "./QrCode";
import { paymentErrorText } from "./paymentText";

/** 交易哈希：0x 开头的 64 位十六进制（EVM 链），或 64 位十六进制（TRON） */
const TX_HASH_PATTERN = /^(0x)?[0-9a-fA-F]{64}$/;

/** USDT：网络、要转的确切金额、收款地址（都能复制）、地址二维码、交易哈希 */
export function CryptoDetails({
  order,
  onCheckNow,
}: {
  order: CreatedOrder;
  onCheckNow: () => void;
}) {
  const { t } = useTranslation();
  const network = [order.cryptoToken, order.cryptoNetwork]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="flex w-full flex-col items-center gap-3">
      {order.cryptoAddress && (
        <QrCode
          text={order.cryptoAddress}
          size={168}
          label={t("luchikey.pay.addressQrLabel")}
        />
      )}
      <p className="m-0 rounded-[12px] bg-[var(--lk-status-warn-bg)] px-3 py-1.5 text-center text-[12.5px] font-semibold leading-[18px] text-[var(--lk-status-warn-fg)]">
        {t("luchikey.pay.exactAmount", { network })}
      </p>
      <dl className="lk-panel m-0 grid w-full grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 px-4 py-3">
        <CopyRow
          label={t("luchikey.pay.cryptoAmount")}
          value={order.cryptoAmount ?? ""}
        />
        <CopyRow
          label={t("luchikey.pay.cryptoAddress")}
          value={order.cryptoAddress ?? ""}
          mono
        />
      </dl>
      <CryptoHashForm order={order} onCheckNow={onCheckNow} />
    </div>
  );
}

/** 补交/核验链上交易哈希（待支付和过期宽限期共用） */
export function CryptoHashForm({
  order,
  onCheckNow,
}: {
  order: CreatedOrder;
  onCheckNow: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const hashId = useId();
  const [hash, setHash] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const cooldown =
    cooldownUntil > now ? Math.ceil((cooldownUntil - now) / 1000) : 0;

  useEffect(() => {
    if (cooldownUntil <= Date.now()) return;
    let timer: number | null = null;
    const stop = () => {
      if (timer === null) return;
      window.clearInterval(timer);
      timer = null;
    };
    const sync = () => {
      const current = Date.now();
      setNow(current);
      if (current >= cooldownUntil) stop();
    };
    const start = () => {
      if (timer !== null || document.hidden || Date.now() >= cooldownUntil) {
        return;
      }
      timer = window.setInterval(sync, 1000);
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        sync();
        start();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [cooldownUntil]);

  const submit = async () => {
    if (inFlightRef.current || submitting || cooldown > 0) return;
    const value = hash.trim();
    if (!TX_HASH_PATTERN.test(value)) {
      setResult(null);
      setError(t("luchikey.pay.badHash"));
      return;
    }
    setError(null);
    setResult(null);
    inFlightRef.current = true;
    setSubmitting(true);
    const target = captureProfileTarget(queryClient);
    try {
      const outcome = await paymentApi.submitTransaction(order.orderId, value);
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      if (outcome.retryAfter && outcome.retryAfter > 0) {
        const current = Date.now();
        setNow(current);
        setCooldownUntil(current + Math.ceil(outcome.retryAfter) * 1000);
      }
      if (outcome.accepted) {
        setBlocked(!outcome.canSubmit && !outcome.retryAfter);
        setResult(outcome.message || t("luchikey.pay.hashSubmitted"));
        onCheckNow();
      } else {
        setBlocked(!outcome.canSubmit && !outcome.retryAfter);
        setError(
          outcome.message || t("luchikey.pay.reason.TRANSACTION_HASH_REJECTED"),
        );
      }
    } catch (err) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      setError(paymentErrorText(t, err));
      reportError(err);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const disabledSubmit = blocked || cooldown > 0;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="flex w-full flex-col gap-1.5"
    >
      <label
        htmlFor={hashId}
        className="text-[12.5px] font-semibold leading-[18px] text-[var(--lk-ink-2)]"
      >
        {t("luchikey.pay.hashLabel")}
      </label>
      <div className="flex gap-2">
        <Input
          id={hashId}
          disabled={submitting}
          className={`${FIELD_CLASS} min-w-0 flex-1 font-mono text-[12px]`}
          placeholder={t("luchikey.pay.hashPlaceholder")}
          value={hash}
          onChange={(event) => {
            setHash(event.target.value);
            setError(null);
            setBlocked(false);
          }}
        />
        <PillButton
          type="submit"
          variant="soft"
          loading={submitting}
          disabled={disabledSubmit}
        >
          {cooldown > 0
            ? t("luchikey.pay.retryCooldown", { seconds: cooldown })
            : t("luchikey.pay.submitHash")}
        </PillButton>
      </div>
      {result && (
        <p
          role="status"
          className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-status-ok-fg)]"
        >
          {result}
        </p>
      )}
      {error && <FormErrorAlert>{error}</FormErrorAlert>}
    </form>
  );
}

function CopyRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  const { t } = useTranslation();
  const { copied, copy: copyValue } = useCopyFeedback();
  const copy = () => {
    void copyValue(value, {
      successMessage: t("luchikey.pay.copied", { what: label }),
      errorMessage: t("luchikey.pay.copyFailed"),
    });
  };
  return (
    <>
      <dt className="text-[12px] leading-4 text-[var(--lk-ink-3)]">{label}</dt>
      <dd
        className={`m-0 min-w-0 break-all text-[13px] leading-[18px] text-[var(--lk-ink-1)] ${mono ? "font-mono font-semibold" : "lk-num font-bold"}`}
      >
        {value}
      </dd>
      <IconCircleButton
        aria-label={t("luchikey.pay.copyWhat", { what: label })}
        icon={copied ? Check : Copy}
        size={32}
        onClick={copy}
      />
    </>
  );
}
