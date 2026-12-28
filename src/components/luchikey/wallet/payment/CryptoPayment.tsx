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
import { useRelayErrorReporter } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { QrCode } from "./QrCode";
import { paymentErrorText } from "./paymentText";

/** 交易哈希：0x 开头的 64 位十六进制（EVM 链），或 64 位十六进制（TRON） */
const TX_HASH_PATTERN = /^(0x)?[0-9a-fA-F]{64}$/;
const EXPLORER_TX_RE =
  /(?:\/(?:tx|transaction|transactions)\/|[?#&](?:tx|txid|hash)=)(0x[0-9a-fA-F]{64}|[0-9a-fA-F]{64})(?=$|[/?#&\s"'`\u201d\u2019】)\]，。；：！？）])/i;
const LABELED_TX_PREFIX_RE =
  /^(?:(?:交易哈希|交易ID|链上哈希|哈希|tx\s*hash|txid|tx|transaction\s*hash|hash)\s*(?:[:：=]\s*#?|#)\s*)/i;
const TX_WRAPPER_RE =
  /^[`"'\u201c\u201d\u2018\u2019【】\[\]（）()]+|[`"'\u201c\u201d\u2018\u2019【】\[\]（）()]+$/g;

export function extractCryptoTxHash(
  raw: string,
  network?: string | null,
): string {
  const text = String(raw ?? "")
    .replace(/[\u00a0\u200b-\u200d\ufeff\u3000]/g, " ")
    .trim();
  if (!text) return "";

  let candidate = "";
  const explorerMatched = EXPLORER_TX_RE.exec(text);
  if (explorerMatched?.[1]) {
    candidate = explorerMatched[1];
  } else {
    const stripped = text
      .replace(LABELED_TX_PREFIX_RE, "")
      .replace(TX_WRAPPER_RE, "")
      .trim();
    if (TX_HASH_PATTERN.test(stripped)) {
      candidate = stripped;
    } else {
      return stripped;
    }
  }

  const net = String(network ?? "")
    .trim()
    .toLowerCase();
  const bare = candidate.replace(/^0x/i, "");
  if (/tron|trc20/.test(net)) {
    return bare;
  }
  if (
    /erc20|ethereum|\beth\b|bsc|bep20|base|polygon|arbitrum|optimism|xlayer|plasma/.test(
      net,
    )
  ) {
    return `0x${bare}`;
  }
  return candidate;
}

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
  const reportError = useRelayErrorReporter();
  const hashId = useId();
  const [hash, setHash] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [terminalAccepted, setTerminalAccepted] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const orderIdRef = useRef(order.orderId);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (orderIdRef.current === order.orderId) return;
    orderIdRef.current = order.orderId;
    inFlightRef.current = false;
    setSubmitting(false);
    setHash("");
    setCooldownUntil(0);
    setBlocked(false);
    setTerminalAccepted(false);
    setError(null);
    setResult(null);
  }, [order.orderId]);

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
    if (inFlightRef.current || submitting || blocked || cooldown > 0) return;
    const value = extractCryptoTxHash(hash, order.cryptoNetwork);
    if (value && value !== hash) {
      setHash(value);
    }
    if (!TX_HASH_PATTERN.test(value)) {
      setResult(null);
      setError(t("luchikey.pay.badHash"));
      return;
    }
    setError(null);
    setResult(null);
    inFlightRef.current = true;
    setSubmitting(true);
    const reqOrderId = order.orderId;
    const target = captureProfileTarget(queryClient);
    try {
      const outcome = await paymentApi.submitTransaction(reqOrderId, value);
      if (
        !mountedRef.current ||
        orderIdRef.current !== reqOrderId ||
        !isSameSessionTarget(queryClient, target)
      ) {
        return;
      }
      const hasRetryAfter = Boolean(
        outcome.retryAfter && outcome.retryAfter > 0,
      );
      if (hasRetryAfter) {
        const current = Date.now();
        setNow(current);
        setCooldownUntil(current + Math.ceil(outcome.retryAfter!) * 1000);
      }
      if (outcome.accepted) {
        setTerminalAccepted(!outcome.canSubmit);
        setBlocked(!outcome.canSubmit && !hasRetryAfter);
        setResult(outcome.message || t("luchikey.pay.hashSubmitted"));
        onCheckNow();
      } else {
        setTerminalAccepted(false);
        setBlocked(!outcome.canSubmit && !hasRetryAfter);
        setError(
          outcome.message || t("luchikey.pay.reason.TRANSACTION_HASH_REJECTED"),
        );
      }
    } catch (err) {
      if (
        !mountedRef.current ||
        orderIdRef.current !== reqOrderId ||
        !isSameSessionTarget(queryClient, target)
      ) {
        return;
      }
      setError(paymentErrorText(t, err));
      reportError(err);
    } finally {
      if (orderIdRef.current === reqOrderId) {
        inFlightRef.current = false;
        if (mountedRef.current) setSubmitting(false);
      }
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
          aria-invalid={error ? true : undefined}
          className={`${FIELD_CLASS} min-w-0 flex-1 font-mono text-[12px]`}
          placeholder={t("luchikey.pay.hashPlaceholder")}
          value={hash}
          onPaste={(event) => {
            const pasted = event.clipboardData?.getData("text") ?? "";
            const extracted = extractCryptoTxHash(pasted, order.cryptoNetwork);
            if (!terminalAccepted) setBlocked(false);
            if (
              extracted &&
              extracted !== pasted &&
              TX_HASH_PATTERN.test(extracted)
            ) {
              event.preventDefault();
              setHash(extracted);
              setError(null);
            }
          }}
          onChange={(event) => {
            setHash(event.target.value);
            if (!terminalAccepted) setBlocked(false);
            setError(null);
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
