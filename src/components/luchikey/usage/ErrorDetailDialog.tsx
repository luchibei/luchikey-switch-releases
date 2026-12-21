import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Activity,
  Copy,
  KeyRound,
  LifeBuoy,
  RotateCw,
  Tags,
  TriangleAlert,
  Wallet,
} from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  PillButton,
  StatusPill,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { ErrorRequestDetail } from "@/lib/api/relayUsage";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/luchikey/format";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { navigateInApp } from "../appNavigation";
import { requestFocusKey } from "../keys/focusKeyIntent";
import { requestPriceView } from "../prices/priceIntent";
import { requestStatusFocus } from "../status/statusIntent";
import { useSupportCenter } from "../support/SupportCenter";
import { draftFromFailedRequest } from "../support/ticketDraft";
import { PaymentCenterContext } from "../wallet/payment/PaymentCenterContext";
import { useErrorDetail } from "./useAccountUsage";
import {
  buildFullDiagnostics,
  buildSafeDiagnosticsSummary,
  errorDiagnosisKey,
  errorRequestType,
  errorSelfHealAction,
  formatErrorMessageForStatus,
  formatErrorStatusLabel,
  isClientDisconnectedStatus,
  isGroupRestrictedError,
  isKnownResetReason,
  sanitizeClientVisibleErrorBody,
  sanitizeClientVisibleErrorText,
  sanitizeClientVisiblePlatform,
  statusTone,
  transportMessage,
} from "./usageText";

/** 错误请求的详情：状态码、类别、可能的原因、安全/完整诊断复制、1-click 自救、错误信息、返回内容、请求 ID */
export function ErrorDetailDialog({
  id,
  onClose,
}: {
  id: number | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const detail = useErrorDetail(id);
  const support = useSupportCenter();
  const paymentCenter = useContext(PaymentCenterContext);

  const diagnosisKey = detail.data ? errorDiagnosisKey(detail.data) : null;
  const selfHeal =
    detail.data && diagnosisKey
      ? errorSelfHealAction(detail.data, diagnosisKey)
      : null;

  const runSelfHeal = () => {
    if (!detail.data || !selfHeal) return;
    const current = detail.data;
    onClose();
    if (selfHeal.kind === "topUp") {
      if (paymentCenter) {
        paymentCenter.openTopUp();
      } else {
        navigateInApp("lkWallet");
      }
      return;
    }
    if (selfHeal.kind === "manageKey") {
      if (current.keyName || selfHeal.openEdit || selfHeal.focusField) {
        requestFocusKey({
          keyName: current.keyName ?? undefined,
          openEdit: selfHeal.openEdit,
          focusField: selfHeal.focusField,
        });
      }
      navigateInApp("lkKeys");
      return;
    }
    if (selfHeal.kind === "viewPrices") {
      requestPriceView({ search: current.model || undefined });
      navigateInApp("lkPrices");
      return;
    }
    if (selfHeal.kind === "viewStatus") {
      if (current.groupName) {
        requestStatusFocus({ groupName: current.groupName });
      }
      navigateInApp("lkStatus");
    }
  };

  // 提交工单：关掉详情，直接进应用里的「提交工单」，模型、状态码、请求 ID 等都预先填好
  const openTicket = () => {
    if (!detail.data) return;
    const isTransport = detail.data.category === "transport_error";
    const baseMessage = formatErrorMessageForStatus(
      detail.data.statusCode,
      transportMessage(t, detail.data),
      t,
    );
    const draft = draftFromFailedRequest(t, {
      ...detail.data,
      message: isTransport
        ? baseMessage
        : sanitizeClientVisibleErrorText(baseMessage, detail.data.category),
    });
    onClose();
    support.openTickets(draft);
  };

  const selfHealIcon =
    selfHeal?.kind === "topUp"
      ? Wallet
      : selfHeal?.kind === "manageKey"
        ? KeyRound
        : selfHeal?.kind === "viewPrices"
          ? Tags
          : Activity;

  const selfHealLabel = selfHeal
    ? t(`luchikey.usageErrors.selfHeal.${selfHeal.kind}`)
    : null;

  return (
    <Dialog
      open={id !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-[620px]">
        <DialogHeading
          icon={TriangleAlert}
          tone="amber"
          title={t("luchikey.usage.errors.detailTitle")}
          description={
            detail.data
              ? `${detail.data.model || "—"} · ${formatErrorStatusLabel(detail.data.statusCode, t)}`
              : ""
          }
        />
        <div className="flex max-h-[min(62vh,560px)] flex-col gap-3 overflow-y-auto px-7 py-3">
          {detail.isError && (
            <FormErrorAlert>
              {t("luchikey.usage.errors.detailFailed", {
                error: relayErrorMessage(t, detail.error),
              })}
            </FormErrorAlert>
          )}
          {detail.data ? (
            <DetailBody detail={detail.data} onClose={onClose} />
          ) : detail.isError ? null : (
            <div
              aria-hidden="true"
              className="h-[220px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          )}
        </div>
        <DialogActions>
          {selfHeal && selfHealLabel && (
            <PillButton
              icon={selfHealIcon}
              data-testid="lk-error-self-heal"
              onClick={runSelfHeal}
            >
              {selfHealLabel}
            </PillButton>
          )}
          {support.enabled && (
            <PillButton
              variant="outline"
              icon={LifeBuoy}
              disabled={!detail.data}
              onClick={openTicket}
            >
              {t("luchikey.usage.errors.contactSupport")}
            </PillButton>
          )}
          {detail.isError && (
            <PillButton
              variant="outline"
              icon={RotateCw}
              loading={detail.isFetching}
              onClick={() => void detail.refetch()}
            >
              {t("luchikey.home.retry")}
            </PillButton>
          )}
          <PillButton variant="muted" onClick={onClose}>
            {t("common.close")}
          </PillButton>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

function DetailBody({
  detail,
  onClose,
}: {
  detail: ErrorRequestDetail;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const isTransport = detail.category === "transport_error";
  const is499 = isClientDisconnectedStatus(detail.statusCode);
  const diagnosisKey = errorDiagnosisKey(detail);
  const showGroupModelsLink = isGroupRestrictedError(detail);
  const reqType = errorRequestType(detail.requestType, detail.stream);
  const rawDisplayMessage = isTransport
    ? transportMessage(t, detail)
    : sanitizeClientVisibleErrorText(
        transportMessage(t, detail),
        detail.category,
      );
  const displayMessage = formatErrorMessageForStatus(
    detail.statusCode,
    rawDisplayMessage,
    t,
  );
  const safeErrorBody = sanitizeClientVisibleErrorBody(
    detail.errorBody,
    detail.category,
  );
  const safeUpstreamStatus =
    detail.upstreamStatusCode !== null &&
    detail.upstreamStatusCode !== 401 &&
    detail.upstreamStatusCode !== 402 &&
    detail.upstreamStatusCode !== 403 &&
    detail.upstreamStatusCode < 500
      ? String(detail.upstreamStatusCode)
      : null;

  const [diagOpen, setDiagOpen] = useState(false);

  const safeSummary = buildSafeDiagnosticsSummary(detail);
  const fullDiagnostics = buildFullDiagnostics(
    detail,
    displayMessage,
    safeErrorBody,
  );

  const copyWithFeedback = async (value: string, successKey: string) => {
    try {
      await copyText(value);
      toast.success(t(successKey));
    } catch {
      toast.error(t("luchikey.usage.detail.copyFailed"));
    }
  };

  const displayGroupName = detail.groupName
    ? formatLocalizedGroupName(detail.groupName, locale) || detail.groupName
    : null;

  const fields: Array<[string, string | null]> = [
    [
      t("luchikey.usageErrors.requestType"),
      reqType ? t(`luchikey.usage.requestType.${reqType}`) : null,
    ],
    [t("luchikey.usage.detail.endpoint"), detail.endpoint],
    [
      t("luchikey.usage.errors.platform"),
      sanitizeClientVisiblePlatform(detail.platform),
    ],
    [t("luchikey.usage.detail.group"), displayGroupName],
    [t("luchikey.usage.errors.upstreamStatus"), safeUpstreamStatus],
    [
      t("luchikey.usageErrors.resetReason"),
      isTransport && isKnownResetReason(detail.resetReason)
        ? detail.resetReason.trim()
        : null,
    ],
    [t("luchikey.usage.detail.ip"), detail.clientIp],
    [t("luchikey.usage.detail.userAgent"), detail.userAgent],
  ];

  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          {isTransport && (
            <span className="text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.usageErrors.clientHttpStatus")}
            </span>
          )}
          <StatusPill tone={statusTone(detail.statusCode)}>
            {formatErrorStatusLabel(detail.statusCode, t)}
          </StatusPill>
          <span className="text-[12.5px] font-semibold text-[var(--lk-ink-2)]">
            {t(`luchikey.usage.errors.categories.${detail.category}`, {
              defaultValue: detail.category,
            })}
          </span>
          <span className="text-[12px] text-[var(--lk-ink-3)]">
            {formatDateTime(detail.createdAt, locale)}
          </span>
        </div>
        {isTransport &&
          !is499 &&
          detail.statusCode >= 200 &&
          detail.statusCode < 300 && (
            <p className="m-0 text-[12px] text-[var(--lk-status-warn-fg)]">
              {t("luchikey.usageErrors.streamFailedAfterHeaders")}
            </p>
          )}
      </div>
      <div className="rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="m-0 text-[12px] font-extrabold text-[var(--lk-status-warn-fg)]">
            {t("luchikey.usage.errors.hintTitle")}
          </p>
          {showGroupModelsLink && (
            <button
              type="button"
              data-testid="lk-error-view-models"
              onClick={() => {
                onClose();
                requestPriceView({ search: detail.model || undefined });
                navigateInApp("lkPrices");
              }}
              className="text-[11.5px] font-semibold text-[var(--lk-link)] hover:underline"
            >
              {t("luchikey.usageErrors.selfHeal.viewPrices")} →
            </button>
          )}
        </div>
        <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--lk-status-warn-fg)]">
          {t(diagnosisKey)}
        </p>
        <p
          data-testid="lk-error-billing-note"
          className="mt-1 text-[11.5px] leading-4 text-[var(--lk-status-warn-fg)] opacity-85"
        >
          {t("luchikey.usageErrors.errorBillingNote")}
        </p>
      </div>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
        {fields
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-[12px] text-[var(--lk-ink-3)]">{label}</dt>
              <dd className="m-0 min-w-0 break-all text-[12.5px] text-[var(--lk-ink-1)]">
                {value}
              </dd>
            </div>
          ))}
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        {detail.requestId && (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="shrink-0 text-[12px] text-[var(--lk-ink-3)]">
              {t("luchikey.usage.detail.requestId")}
            </span>
            <code className="lk-num min-w-0 truncate text-[12px] text-[var(--lk-ink-1)]">
              {detail.requestId}
            </code>
            <PillButton
              size="sm"
              variant="ghost"
              icon={Copy}
              onClick={() =>
                void copyWithFeedback(
                  detail.requestId!,
                  "luchikey.usage.detail.copied",
                )
              }
            >
              {t("luchikey.usage.detail.copy")}
            </PillButton>
          </div>
        )}
        <PillButton
          size="sm"
          variant="outline"
          icon={Copy}
          data-testid="lk-copy-safe-diagnostics"
          onClick={() =>
            void copyWithFeedback(
              safeSummary,
              "luchikey.usageErrors.diagnosticsCopied",
            )
          }
        >
          {t("luchikey.usageErrors.copySafeDiagnostics")}
        </PillButton>
      </div>
      <div className="rounded-[12px] border border-[var(--lk-line)] bg-[var(--lk-fill)] px-3 py-2 text-[12px]">
        <button
          type="button"
          aria-expanded={diagOpen}
          data-testid="lk-toggle-diagnostic-preview"
          onClick={() => setDiagOpen((prev) => !prev)}
          className="flex w-full cursor-pointer items-center justify-between text-left font-semibold text-[var(--lk-ink-2)]"
        >
          <span>{t("luchikey.usageErrors.diagnosticPreview")}</span>
          <span aria-hidden="true" className="text-[11px] opacity-70">
            {diagOpen ? "▾" : "▸"}
          </span>
        </button>
        {diagOpen && (
          <>
            <pre className="mt-2 max-h-[180px] overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-4 text-[var(--lk-ink-2)]">
              {fullDiagnostics}
            </pre>
            <div className="mt-2">
              <PillButton
                size="sm"
                variant="outline"
                icon={Copy}
                data-testid="lk-copy-full-diagnostics"
                onClick={() =>
                  void copyWithFeedback(
                    fullDiagnostics,
                    "luchikey.usageErrors.diagnosticsCopied",
                  )
                }
              >
                {t("luchikey.usageErrors.copyFullDiagnostics")}
              </PillButton>
            </div>
          </>
        )}
      </div>
      <section className="flex flex-col gap-1">
        <h3 className="m-0 text-[12px] font-extrabold text-[var(--lk-ink-3)]">
          {t("luchikey.usage.errors.message")}
        </h3>
        <p className="m-0 whitespace-pre-wrap break-words text-[12.5px] leading-[18px] text-[var(--lk-ink-1)]">
          {displayMessage || "—"}
        </p>
      </section>
      {safeErrorBody && (
        <section className="flex flex-col gap-1">
          <h3 className="m-0 text-[12px] font-extrabold text-[var(--lk-ink-3)]">
            {isTransport
              ? t("luchikey.usageErrors.gatewayErrorBody")
              : t("luchikey.usage.errors.body")}
          </h3>
          <pre className="m-0 max-h-[220px] overflow-auto whitespace-pre-wrap break-all rounded-[12px] bg-[var(--lk-fill)] px-3 py-2 font-mono text-[11.5px] leading-4 text-[var(--lk-ink-2)]">
            {safeErrorBody}
          </pre>
        </section>
      )}
    </>
  );
}
