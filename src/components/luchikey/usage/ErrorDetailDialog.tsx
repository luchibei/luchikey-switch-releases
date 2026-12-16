import { useTranslation } from "react-i18next";
import { Copy, LifeBuoy, RotateCw, TriangleAlert } from "lucide-react";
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
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useSupportCenter } from "../support/SupportCenter";
import { draftFromFailedRequest } from "../support/ticketDraft";
import { useErrorDetail } from "./useAccountUsage";
import {
  errorDiagnosisKey,
  errorRequestType,
  isKnownResetReason,
  statusTone,
  transportMessage,
} from "./usageText";

/** 错误请求的详情：状态码、类别、可能的原因、错误信息、返回内容、请求 ID */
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
  // 提交工单：关掉详情，直接进应用里的「提交工单」，模型、状态码、请求 ID 等都预先填好
  const openTicket = () => {
    if (!detail.data) return;
    const isTransport = detail.data.category === "transport_error";
    const draft = draftFromFailedRequest(t, {
      ...detail.data,
      message: isTransport
        ? transportMessage(t, detail.data)
        : sanitizeClientVisibleErrorText(
            transportMessage(t, detail.data),
            detail.data.category,
          ),
    });
    onClose();
    support.openTickets(draft);
  };

  return (
    <Dialog
      open={id !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-[600px]">
        <DialogHeading
          icon={TriangleAlert}
          tone="amber"
          title={t("luchikey.usage.errors.detailTitle")}
          description={
            detail.data
              ? `${detail.data.model || "—"} · ${detail.data.statusCode}`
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
            <DetailBody detail={detail.data} />
          ) : detail.isError ? null : (
            <div
              aria-hidden="true"
              className="h-[220px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
            />
          )}
        </div>
        <DialogActions>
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

const INTERNAL_UPSTREAM_PLATFORMS = new Set([
  "antigravity",
  "opencode_go",
  "typesafe",
  "command_code",
  "cline",
  "ollama_cloud",
  "vertex",
  "bedrock",
  "gateway",
]);

const SUPPLIER_EXPLICIT_LEAK_RE =
  /(?:no\s+available\s+(?:accounts?|channels?|providers?)|remain_quota|user_quota|预扣费额度失败|账户欠费|账号欠费|无可用账号|无可用渠道|分组无可用渠道|上游渠道|智能路由|固定商家|个人池|new-api|one-api|openrouter|aihubmix|packycode|dmxapi|zenmux|cubence|88api|typesafe|commandcode|antigravity|prism adapter|excel bps|basispoints|https?:\/\/(?!(?:platform\.openai\.com|developers\.openai\.com|cookbook\.openai\.com|help\.openai\.com|docs\.anthropic\.com|docs\.claude\.com|ai\.google\.dev|docs\.x\.ai|api-docs\.deepseek\.com)(?:\/|$|\s)))/i;

const UPSTREAM_BALANCE_LEAK_RE =
  /(?:insufficient\s+(?:account\s+|user\s+|organization\s+|team\s+)?(?:balance|quota|credit)|余额不足|额度已用尽)/i;

const FALLBACK_UPSTREAM_MSG = "Upstream service temporarily unavailable";

function looksLikeSupplierLeak(
  text: string,
  category: string | null | undefined,
): boolean {
  if (SUPPLIER_EXPLICIT_LEAK_RE.test(text)) return true;
  if (category !== "auth" && UPSTREAM_BALANCE_LEAK_RE.test(text)) return true;
  return false;
}

function sanitizeClientVisibleErrorText(
  raw: string | null | undefined,
  category?: string | null,
): string {
  const text = (raw ?? "").trim();
  if (!text) return "";
  return looksLikeSupplierLeak(text, category) ? FALLBACK_UPSTREAM_MSG : text;
}

function sanitizeClientVisibleErrorBody(
  raw: string | null | undefined,
  category?: string | null,
): string {
  const text = (raw ?? "").trim();
  if (!text) return "";
  if (looksLikeSupplierLeak(text, category)) {
    return JSON.stringify(
      {
        error: {
          type: "upstream_error",
          message: FALLBACK_UPSTREAM_MSG,
        },
      },
      null,
      2,
    );
  }
  return text;
}

function sanitizeClientVisiblePlatform(platform: string | null | undefined): string | null {
  const p = (platform ?? "").trim();
  if (!p) return null;
  if (INTERNAL_UPSTREAM_PLATFORMS.has(p.toLowerCase())) return null;
  return p;
}

function DetailBody({ detail }: { detail: ErrorRequestDetail }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const isTransport = detail.category === "transport_error";
  const diagnosisKey = errorDiagnosisKey(detail);
  const reqType = errorRequestType(detail.requestType, detail.stream);
  const displayMessage = isTransport
    ? transportMessage(t, detail)
    : sanitizeClientVisibleErrorText(
        transportMessage(t, detail),
        detail.category,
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
  const copyRequestId = async () => {
    if (!detail.requestId) return;
    try {
      await copyText(detail.requestId);
      toast.success(t("luchikey.usage.detail.copied"));
    } catch {
      toast.error(t("luchikey.usage.detail.copyFailed"));
    }
  };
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
    [t("luchikey.usage.detail.group"), detail.groupName],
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
            {detail.statusCode}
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
        {isTransport && detail.statusCode >= 200 && detail.statusCode < 300 && (
          <p className="m-0 text-[12px] text-[var(--lk-status-warn-fg)]">
            {t("luchikey.usageErrors.streamFailedAfterHeaders")}
          </p>
        )}
      </div>
      <div className="rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2">
        <p className="m-0 text-[12px] font-extrabold text-[var(--lk-status-warn-fg)]">
          {t("luchikey.usage.errors.hintTitle")}
        </p>
        <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-status-warn-fg)]">
          {t(diagnosisKey)}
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
      {detail.requestId && (
        <div className="flex min-w-0 items-center gap-2">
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
            onClick={() => void copyRequestId()}
          >
            {t("luchikey.usage.detail.copy")}
          </PillButton>
        </div>
      )}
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
