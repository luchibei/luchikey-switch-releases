import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { getCalibratedNowMs } from "@/lib/luchikey/paymentClock";
import { Clock, ExternalLink, RefreshCw } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { isRelayError } from "@/lib/api/relayAccount";
import { invoicesApi, type Invoice } from "@/lib/api/relayInvoices";
import { settingsApi } from "@/lib/api/settings";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { safePaymentUrl } from "@/lib/luchikey/safeUrl";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { QrCode } from "../wallet/payment/QrCode";
import { formatCny, formatInvoiceCountdown } from "./invoiceFormat";
import { invoiceQueryKeys } from "./invoiceQueries";
import { InvoiceStatusPill } from "./InvoiceStatusPill";

const POLL_INTERVAL_MS = 5_000;
const MAX_WATCH_MS = 35 * 60_000;
const MAX_POLL_BACKOFF_MS = 30_000;
const MAX_RETRY_AFTER_MS = 300_000;
const MIN_RETRY_AFTER_MS = POLL_INTERVAL_MS;
const COUNTDOWN_TICK_MS = 1_000;
const FIVE_MIN_MS = 5 * 60 * 1_000;
const ONE_MIN_MS = 60 * 1_000;
const PAY_LINK_REFRESH_AGE_MS = 2 * 60 * 1_000;

function isTerminalInvoicePollError(error: unknown): boolean {
  if (!isRelayError(error)) return false;
  return (
    error.status === 401 ||
    error.status === 403 ||
    error.status === 404 ||
    error.kind === "notFound" ||
    error.kind === "forbidden" ||
    error.kind === "notSignedIn" ||
    error.kind === "sessionExpired" ||
    error.kind === "accountDisabled"
  );
}

function computeInvoicePollDelay(
  error: unknown,
  failureCount: number,
): number | null {
  if (isTerminalInvoicePollError(error)) return null;
  const expBackoff = Math.min(
    MAX_POLL_BACKOFF_MS,
    POLL_INTERVAL_MS * 2 ** Math.min(3, Math.max(1, failureCount)),
  );
  if (
    isRelayError(error) &&
    (error.status === 429 || error.kind === "rateLimited")
  ) {
    const retryAfter = error.retryAfter;
    if (
      typeof retryAfter === "number" &&
      Number.isFinite(retryAfter) &&
      retryAfter > 0
    ) {
      return Math.min(
        MAX_RETRY_AFTER_MS,
        Math.max(MIN_RETRY_AFTER_MS, retryAfter * 1000),
      );
    }
    return Math.max(MIN_RETRY_AFTER_MS, expBackoff);
  }
  return expBackoff;
}

interface InvoiceFeePayDialogProps {
  invoice: Invoice | null;
  onClose: () => void;
  onPaid: (updated: Invoice) => void;
}

/**
 * 官方代充开票手续费支付弹窗：
 * 1 秒实时倒计时（独立叶子组件 + 隐藏标签页暂停 + 仅里程碑读屏播报）、金额明细、可选二维码、
 * 打开时若缺 payUrl/qrCode 自动幂等拉取 POST /invoices/:id/pay-fee、
 * 每 5 秒稳定轮询 GET /invoices/:id + activeIdRef 防串单，离开 awaiting_fee_payment 自动关闭并回调。
 */
export function InvoiceFeePayDialog({
  invoice,
  onClose,
  onPaid,
}: InvoiceFeePayDialogProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const { status, reportError } = useRelayAccount();
  const relayOrigin = status?.effectiveOrigin ?? status?.host;
  const open = invoice !== null;

  const [current, setCurrent] = useState<Invoice | null>(invoice);
  const [expiredByTimer, setExpiredByTimer] = useState(false);
  const [loadingPayFee, setLoadingPayFee] = useState(false);
  const [openingPay, setOpeningPay] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const paidHandledRef = useRef(false);
  const activeIdRef = useRef<number | null>(invoice?.id ?? null);
  const autoPayFeeIdRef = useRef<number | null>(null);
  const payLinkFetchedAtRef = useRef<number>(Date.now());
  const forcePayFeeRefreshRef = useRef(false);
  const inFlightReqRef = useRef<{
    id: number;
    token: number;
    promise: Promise<{
      nextDelayMs: number | null;
      error?: unknown;
      reported?: boolean;
    }>;
  } | null>(null);
  const inFlightTokenRef = useRef(0);
  const manualCheckTokenRef = useRef(0);
  const pollFailureCountRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const active = current ?? invoice;
  const activeRef = useRef<Invoice | null>(active);
  activeRef.current = active;
  activeIdRef.current = invoice?.id ?? null;

  useEffect(() => {
    setCurrent(invoice);
    setError(null);
    const dl = invoice?.feeExpiresAt ? Date.parse(invoice.feeExpiresAt) : NaN;
    setExpiredByTimer(Number.isFinite(dl) && getCalibratedNowMs() >= dl);
    paidHandledRef.current = false;
    autoPayFeeIdRef.current = null;
    payLinkFetchedAtRef.current = Date.now();
    forcePayFeeRefreshRef.current = false;
    pollFailureCountRef.current = 0;
    setLoadingPayFee(false);
  }, [invoice]);

  const activeId = active?.id ?? null;
  const awaitingFee = active?.status === "awaiting_fee_payment";
  const deadline = active?.feeExpiresAt ? Date.parse(active.feeExpiresAt) : NaN;
  const expired =
    active?.status === "cancelled" ||
    (awaitingFee &&
      (expiredByTimer ||
        (Number.isFinite(deadline) && getCalibratedNowMs() >= deadline)));

  const handleStatusUpdate = useCallback(
    (latest: Invoice) => {
      if (!mountedRef.current || activeIdRef.current !== latest.id) return;
      setCurrent((prev) => {
        const keepPrevLink =
          latest.status === "awaiting_fee_payment" &&
          (!latest.feePaymentOrderNo ||
            !prev?.feePaymentOrderNo ||
            latest.feePaymentOrderNo === prev.feePaymentOrderNo);
        const nextPayUrl =
          latest.payUrl ?? (keepPrevLink ? (prev?.payUrl ?? null) : null);
        const nextQrCode =
          latest.qrCode ?? (keepPrevLink ? (prev?.qrCode ?? null) : null);
        if (latest.payUrl || latest.qrCode) {
          payLinkFetchedAtRef.current = Date.now();
        }
        return {
          ...latest,
          payUrl: nextPayUrl,
          qrCode: nextQrCode,
        };
      });
      if (latest.feeExpiresAt) {
        const nextDeadline = Date.parse(latest.feeExpiresAt);
        if (Number.isFinite(nextDeadline)) {
          setExpiredByTimer(getCalibratedNowMs() >= nextDeadline);
        }
      }
      if (latest.status !== "awaiting_fee_payment" && !paidHandledRef.current) {
        paidHandledRef.current = true;
        void queryClient.invalidateQueries({ queryKey: invoiceQueryKeys.all });
        if (
          latest.status === "pending" ||
          latest.status === "processing" ||
          latest.status === "issued"
        ) {
          toast.success(
            t("luchikey.invoices.feePay.paidToast", {
              defaultValue: "开票手续费已支付，申请已进入待审核队列",
            }),
          );
          onPaid(latest);
        }
      }
    },
    [onPaid, queryClient, t],
  );

  // 打开弹窗恢复支付时，若列表/详情未携带 payUrl/qrCode，自动幂等调一次 payFee 获取二维码与支付链接
  useEffect(() => {
    if (
      !open ||
      activeId === null ||
      !awaitingFee ||
      expired ||
      active?.payUrl ||
      active?.qrCode ||
      autoPayFeeIdRef.current === activeId
    ) {
      return;
    }
    autoPayFeeIdRef.current = activeId;
    const reqId = activeId;
    setLoadingPayFee(true);
    void invoicesApi
      .payFee(reqId)
      .then((refreshed) => {
        if (!mountedRef.current || activeIdRef.current !== reqId) return;
        payLinkFetchedAtRef.current = Date.now();
        handleStatusUpdate(refreshed);
      })
      .catch((err) => {
        if (!mountedRef.current || activeIdRef.current !== reqId) return;
        setError(relayErrorMessage(t, err));
        reportError(err);
      })
      .finally(() => {
        if (mountedRef.current && activeIdRef.current === reqId) {
          setLoadingPayFee(false);
        }
      });
  }, [
    open,
    activeId,
    awaitingFee,
    expired,
    active?.payUrl,
    active?.qrCode,
    handleStatusUpdate,
    reportError,
    t,
  ]);

  const checkStatus = useCallback(
    async (manual = false): Promise<{ nextDelayMs: number | null }> => {
      const target = activeRef.current;
      if (!target) return { nextDelayMs: null };
      const reqId = target.id;
      const existing = inFlightReqRef.current;
      if (existing?.id === reqId) {
        if (!manual) {
          return { nextDelayMs: POLL_INTERVAL_MS };
        }
        const manualToken = ++manualCheckTokenRef.current;
        setChecking(true);
        setError(null);
        try {
          const outcome = await existing.promise;
          if (
            outcome.error !== undefined &&
            !outcome.reported &&
            mountedRef.current &&
            activeIdRef.current === reqId
          ) {
            setError(relayErrorMessage(t, outcome.error));
            reportError(outcome.error);
          }
          return { nextDelayMs: outcome.nextDelayMs };
        } finally {
          if (
            mountedRef.current &&
            activeIdRef.current === reqId &&
            manualCheckTokenRef.current === manualToken
          ) {
            setChecking(false);
          }
        }
      }
      const token = ++inFlightTokenRef.current;
      const manualToken = manual ? ++manualCheckTokenRef.current : 0;
      if (manual) {
        setChecking(true);
        setError(null);
      }
      const promise = (async (): Promise<{
        nextDelayMs: number | null;
        error?: unknown;
        reported?: boolean;
      }> => {
        try {
          const latest = await invoicesApi.get(reqId);
          if (activeIdRef.current === reqId) {
            pollFailureCountRef.current = 0;
          }
          handleStatusUpdate(latest);
          if (latest.status !== "awaiting_fee_payment") {
            return { nextDelayMs: null };
          }
          return { nextDelayMs: POLL_INTERVAL_MS };
        } catch (err) {
          if (activeIdRef.current !== reqId) {
            return { nextDelayMs: null };
          }
          pollFailureCountRef.current += 1;
          const nextDelayMs = computeInvoicePollDelay(
            err,
            pollFailureCountRef.current,
          );
          const shouldReport =
            (manual || nextDelayMs === null) &&
            mountedRef.current &&
            activeIdRef.current === reqId;
          if (shouldReport) {
            setError(relayErrorMessage(t, err));
            reportError(err);
          }
          return { nextDelayMs, error: err, reported: shouldReport };
        } finally {
          if (inFlightReqRef.current?.token === token) {
            inFlightReqRef.current = null;
          }
          if (
            manual &&
            mountedRef.current &&
            activeIdRef.current === reqId &&
            manualCheckTokenRef.current === manualToken
          ) {
            setChecking(false);
          }
        }
      })();
      inFlightReqRef.current = { id: reqId, token, promise };
      const { nextDelayMs } = await promise;
      return { nextDelayMs };
    },
    [handleStatusUpdate, reportError, t],
  );

  // 链式 setTimeout 轮询：互斥防并发堆积、终态错误停止、429 遵循 retryAfter 退避、缺失 deadline 时启用 MAX_WATCH_MS 兜底
  useEffect(() => {
    if (!open || activeId === null || !awaitingFee || expired) {
      return;
    }
    let activeLoop = true;
    let timer: number | null = null;
    const startedAt = Date.now();
    const hasFiniteDeadline = Number.isFinite(deadline);

    const schedule = (delayMs: number) => {
      if (!activeLoop) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        void tick();
      }, delayMs);
    };

    const tick = async () => {
      if (!activeLoop) return;
      const nowBefore = getCalibratedNowMs();
      if (
        hasFiniteDeadline
          ? nowBefore >= deadline
          : nowBefore - startedAt >= MAX_WATCH_MS
      ) {
        if (
          hasFiniteDeadline &&
          mountedRef.current &&
          activeIdRef.current === activeId
        ) {
          setExpiredByTimer(true);
        }
        return;
      }
      const { nextDelayMs } = await checkStatus(false);
      if (!activeLoop || nextDelayMs === null) return;
      const nowAfter = getCalibratedNowMs();
      if (
        hasFiniteDeadline
          ? nowAfter >= deadline
          : nowAfter - startedAt >= MAX_WATCH_MS
      ) {
        return;
      }
      const remainingCap = hasFiniteDeadline
        ? Math.max(0, deadline - nowAfter)
        : Math.max(0, MAX_WATCH_MS - (nowAfter - startedAt));
      schedule(Math.min(nextDelayMs, remainingCap));
    };

    schedule(POLL_INTERVAL_MS);
    return () => {
      activeLoop = false;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
  }, [open, activeId, awaitingFee, expired, deadline, checkStatus]);

  const openCheckout = async () => {
    const target = activeRef.current;
    if (!target || openingPay) return;
    const reqId = target.id;
    setOpeningPay(true);
    setError(null);
    try {
      let targetUrl = safePaymentUrl(target.payUrl, relayOrigin);
      const linkStale =
        forcePayFeeRefreshRef.current ||
        Date.now() - payLinkFetchedAtRef.current >= PAY_LINK_REFRESH_AGE_MS;
      if (!targetUrl || linkStale) {
        const refreshed = await invoicesApi.payFee(reqId);
        if (!mountedRef.current || activeIdRef.current !== reqId) return;
        forcePayFeeRefreshRef.current = false;
        payLinkFetchedAtRef.current = Date.now();
        handleStatusUpdate(refreshed);
        if (refreshed.status !== "awaiting_fee_payment") return;
        targetUrl = safePaymentUrl(refreshed.payUrl, relayOrigin);
      }
      if (!targetUrl) {
        forcePayFeeRefreshRef.current = true;
        setError(
          t("luchikey.invoices.feePay.openFailed", {
            defaultValue: "打不开支付页面，请稍后重试",
          }),
        );
        return;
      }
      await settingsApi.openExternal(targetUrl);
    } catch (err) {
      forcePayFeeRefreshRef.current = true;
      if (mountedRef.current && activeIdRef.current === reqId) {
        setError(relayErrorMessage(t, err));
        reportError(err);
      }
    } finally {
      if (mountedRef.current && activeIdRef.current === reqId) {
        setOpeningPay(false);
      }
    }
  };

  const feeText = active ? formatCny(active.fee, locale) : "";

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className={NARROW_DIALOG_CLASS}
        data-testid="lk-invoice-fee-pay-dialog"
      >
        <DialogHeading
          icon={Clock}
          tone="amber"
          title={t("luchikey.invoices.feePay.title", {
            defaultValue: "支付开票手续费",
          })}
          description={t("luchikey.invoices.feePay.subtitle", {
            defaultValue: "完成支付宝付款后将自动进入开票审核队列",
          })}
        />

        {active && (
          <div className="flex min-h-0 flex-auto flex-col items-center gap-3.5 overflow-y-auto px-7 py-2">
            <div className="lk-panel flex w-full flex-col gap-2 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[13.5px] font-bold text-[var(--lk-ink-1)]">
                  {active.title}
                </span>
                <InvoiceStatusPill status={active.status} />
              </div>
              <span className="lk-num text-[11.5px] text-[var(--lk-ink-3)]">
                {active.invoiceNo}
              </span>
              <dl className="m-0 mt-1 grid grid-cols-[1fr_auto] gap-y-1.5 border-t border-[var(--lk-line)] pt-2 text-[12.5px]">
                <dt className="text-[var(--lk-ink-3)]">
                  {t("luchikey.invoices.feePay.orderAmount", {
                    defaultValue: "订单合计",
                  })}
                </dt>
                <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
                  {formatCny(active.orderAmount, locale)}
                </dd>
                <dt className="text-[var(--lk-ink-3)]">
                  {t("luchikey.invoices.feePay.invoiceAmount", {
                    defaultValue: "票面金额",
                  })}
                </dt>
                <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
                  {formatCny(active.amount, locale)}
                </dd>
                <dt className="font-semibold text-[var(--lk-ink-1)]">
                  {t("luchikey.invoices.feePay.feeAmount", {
                    defaultValue: "需付手续费",
                  })}
                </dt>
                <dd className="lk-num m-0 text-[18px] font-extrabold text-[var(--lk-navy)]">
                  {feeText}
                </dd>
              </dl>
            </div>

            {expired ? (
              <div className="w-full">
                <FormErrorAlert>
                  {t("luchikey.invoices.feePay.expired", {
                    defaultValue: "手续费支付已超时关闭，请重新提交开票申请。",
                  })}
                </FormErrorAlert>
              </div>
            ) : (
              <>
                {Number.isFinite(deadline) && (
                  <FeePayCountdown
                    deadline={deadline}
                    active={open && awaitingFee && !expired}
                    onExpire={() => {
                      setExpiredByTimer(true);
                      void checkStatus(false);
                    }}
                  />
                )}

                {loadingPayFee && !active.qrCode ? (
                  <div
                    aria-hidden="true"
                    className="h-[196px] w-[196px] rounded-[16px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
                  />
                ) : (
                  active.qrCode && (
                    <QrCode
                      text={active.qrCode}
                      size={196}
                      label={t("luchikey.invoices.feePay.qrLabel", {
                        defaultValue: "支付宝手续费付款码",
                      })}
                    />
                  )
                )}

                <PillButton
                  size="lg"
                  fullWidth
                  icon={ExternalLink}
                  loading={openingPay}
                  onClick={() => void openCheckout()}
                >
                  {t("luchikey.invoices.feePay.openAlipay", {
                    fee: feeText,
                    defaultValue: `前往支付宝支付手续费 ${feeText}`,
                  })}
                </PillButton>

                <p className="m-0 text-center text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                  {t("luchikey.invoices.feePay.pollingHint", {
                    defaultValue:
                      "每 5 秒自动同步付款状态，支付完成后自动关闭窗口",
                  })}
                </p>
              </>
            )}

            {error && (
              <div className="w-full">
                <FormErrorAlert>{error}</FormErrorAlert>
              </div>
            )}
          </div>
        )}

        <DialogActions>
          <PillButton variant="muted" onClick={onClose}>
            {t("common.close")}
          </PillButton>
          {active && active.status === "awaiting_fee_payment" && (
            <PillButton
              variant="outline"
              icon={RefreshCw}
              loading={checking}
              onClick={() => void checkStatus(true)}
            >
              {checking
                ? t("luchikey.invoices.feePay.checking", {
                    defaultValue: "正在查询…",
                  })
                : t("luchikey.invoices.feePay.checkStatus", {
                    defaultValue: "我已支付，检查状态",
                  })}
            </PillButton>
          )}
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

/** 独立倒计时叶子组件：窗口隐藏时暂停 tick，仅在 5m / 1m / 超时里程碑通过 sr-only 播报 */
function FeePayCountdown({
  deadline,
  active,
  onExpire,
}: {
  deadline: number;
  active: boolean;
  onExpire: () => void;
}) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => getCalibratedNowMs());
  const announcedBucketRef = useRef<"5m" | "1m" | "expired" | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  useEffect(() => {
    setNow(getCalibratedNowMs());
    announcedBucketRef.current = null;
    setAnnouncement("");
  }, [deadline]);

  useEffect(() => {
    if (!active || !Number.isFinite(deadline)) return;
    let timer: number | null = null;

    const tick = () => {
      const ts = getCalibratedNowMs();
      setNow(ts);
      if (ts >= deadline) {
        if (timer !== null) {
          window.clearInterval(timer);
          timer = null;
        }
        onExpireRef.current();
      }
    };

    const start = () => {
      if (
        timer !== null ||
        document.hidden ||
        getCalibratedNowMs() >= deadline
      ) {
        return;
      }
      timer = window.setInterval(tick, COUNTDOWN_TICK_MS);
    };

    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        tick();
        start();
      }
    };

    tick();
    start();
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [active, deadline]);

  const remainingMs = Math.max(0, deadline - now);

  useEffect(() => {
    if (!active) return;
    if (remainingMs <= 0 && announcedBucketRef.current !== "expired") {
      announcedBucketRef.current = "expired";
      setAnnouncement(
        t("luchikey.invoices.feePay.expired", {
          defaultValue: "手续费支付已超时关闭，请重新提交开票申请。",
        }),
      );
    } else if (
      remainingMs > 0 &&
      remainingMs <= ONE_MIN_MS &&
      announcedBucketRef.current !== "1m" &&
      announcedBucketRef.current !== "expired"
    ) {
      announcedBucketRef.current = "1m";
      setAnnouncement(
        t("luchikey.invoices.feePay.countdown", {
          time: formatInvoiceCountdown(remainingMs),
          defaultValue: `支付剩余时间 ${formatInvoiceCountdown(remainingMs)}`,
        }),
      );
    } else if (
      remainingMs > ONE_MIN_MS &&
      remainingMs <= FIVE_MIN_MS &&
      announcedBucketRef.current === null
    ) {
      announcedBucketRef.current = "5m";
      setAnnouncement(
        t("luchikey.invoices.feePay.countdown", {
          time: formatInvoiceCountdown(remainingMs),
          defaultValue: `支付剩余时间 ${formatInvoiceCountdown(remainingMs)}`,
        }),
      );
    }
  }, [active, remainingMs, t]);

  return (
    <>
      <p className="lk-num m-0 text-[13px] font-semibold text-[var(--lk-status-warn-fg)]">
        {t("luchikey.invoices.feePay.countdown", {
          time: formatInvoiceCountdown(remainingMs),
          defaultValue: `支付剩余时间 ${formatInvoiceCountdown(remainingMs)}`,
        })}
      </p>
      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </>
  );
}
