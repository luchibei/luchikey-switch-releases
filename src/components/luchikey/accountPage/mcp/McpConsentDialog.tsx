import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, ShieldCheck } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  mcpGatewayApi,
  type McpConsentDecisionResult,
  type McpConsentPreview,
} from "@/lib/api/relayMcp";
import type { Profile } from "@/lib/api/relayProfile";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useRelayErrorReporter } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { DialogForm, FormField, NoticeBox } from "../profile/formParts";

export interface McpConsentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 从深链接唤起时自动代入并解析的 `/mcp/authorize` 链接 */
  initialLink?: string | null;
  /** 当前账号是否为管理员（用于在弹窗内提示 admin scope 需在网页完成两步验证后授权） */
  isAdmin?: boolean;
  onCompleted?: (result: McpConsentDecisionResult) => void;
}

/**
 * MCP 工具 OAuth 授权确认弹窗：
 * 1. 用户粘贴工具打印的 `/mcp/authorize?...` 链接，Rust 校验 loopback / resource / 登录会话后返回摘要预览。
 * 2. 用户核对客户端名、本机回调地址、授权邮箱并勾选是否仅只读。
 * 3. 点「允许授权」或「拒绝」后，由 Rust 将 `redirect_url` 直接送达本机工具（不把授权码交给前端）。
 */
export function McpConsentDialog({
  open,
  onOpenChange,
  initialLink,
  isAdmin,
  onCompleted,
}: McpConsentDialogProps) {
  const { t } = useTranslation();
  const [generation, setGeneration] = useState(0);
  const [busy, setBusy] = useState(false);

  const handleOpenChange = (next: boolean) => {
    if (!next && busy) return;
    if (!next) {
      setGeneration((g) => g + 1);
    }
    onOpenChange(next);
  };

  const forceClose = () => {
    setBusy(false);
    setGeneration((g) => g + 1);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className={cn(NARROW_DIALOG_CLASS, "max-h-[90vh]")}
        data-testid="lk-mcp-consent-dialog"
      >
        <DialogHeading
          icon={ShieldCheck}
          title={t("luchikey.mcp.dialogTitle")}
          description={t("luchikey.mcp.dialogDesc")}
        />
        {open && (
          <McpConsentInner
            key={generation}
            initialLink={initialLink}
            isAdmin={isAdmin}
            busy={busy}
            onBusyChange={setBusy}
            onClose={() => handleOpenChange(false)}
            onForceClose={forceClose}
            onCompleted={onCompleted}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function McpConsentInner({
  initialLink,
  isAdmin,
  busy,
  onBusyChange,
  onClose,
  onForceClose,
  onCompleted,
}: {
  initialLink?: string | null;
  isAdmin?: boolean;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onForceClose: () => void;
  onCompleted?: (result: McpConsentDecisionResult) => void;
}) {
  const { t } = useTranslation();
  const reportError = useRelayErrorReporter();
  const linkId = useId();
  const readOnlyId = useId();
  const queryClient = useQueryClient();
  const trimmedInitial = initialLink?.trim() ?? "";
  const [link, setLink] = useState(trimmedInitial);
  const [preview, setPreview] = useState<McpConsentPreview | null>(null);
  // 最小权限默认只读（与 Web Console MCPOAuthAuthorizeView 对齐）
  const [readOnly, setReadOnly] = useState(true);
  const adminUser =
    isAdmin ??
    queryClient.getQueryData<Profile>(relayQueryKeys.profile)?.role === "admin";
  const [error, setError] = useState<string | null>(null);
  const busyInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const latestRef = useRef({ onBusyChange, reportError, t });
  latestRef.current = { onBusyChange, reportError, t };

  useEffect(() => {
    if (!trimmedInitial) return;
    let active = true;
    const target = captureProfileTarget(queryClient);
    busyInFlightRef.current = true;
    setError(null);
    latestRef.current.onBusyChange(true);
    void mcpGatewayApi
      .openConsent(trimmedInitial)
      .then((inspected) => {
        if (!active || !isSameSessionTarget(queryClient, target)) return;
        setPreview(inspected);
        setLink("");
      })
      .catch((err) => {
        if (!active || !isSameSessionTarget(queryClient, target)) return;
        latestRef.current.reportError(err);
        setError(relayErrorMessage(latestRef.current.t, err));
      })
      .finally(() => {
        busyInFlightRef.current = false;
        if (active) latestRef.current.onBusyChange(false);
      });
    return () => {
      active = false;
      busyInFlightRef.current = false;
      latestRef.current.onBusyChange(false);
    };
  }, [trimmedInitial, queryClient]);

  const inspectLink = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || busyInFlightRef.current || !link.trim()) return;
    busyInFlightRef.current = true;
    setError(null);
    onBusyChange(true);
    const target = captureProfileTarget(queryClient);
    try {
      const inspected = await mcpGatewayApi.openConsent(link.trim());
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      setPreview(inspected);
      setLink("");
    } catch (err) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      reportError(err);
      setError(relayErrorMessage(t, err));
    } finally {
      busyInFlightRef.current = false;
      if (mountedRef.current) onBusyChange(false);
    }
  };

  const submitDecision = async (approved: boolean) => {
    if (!preview || busy || busyInFlightRef.current) return;
    busyInFlightRef.current = true;
    setError(null);
    onBusyChange(true);
    const target = captureProfileTarget(queryClient);
    try {
      const result = await mcpGatewayApi.decideConsent({
        handle: preview.handle,
        approved,
        readOnly,
      });
      if (!isSameSessionTarget(queryClient, target)) return;
      if (mountedRef.current) {
        setPreview(null);
        setLink("");
        onCompleted?.(result);
      }
      if (!result.approved) {
        toast.info(t("luchikey.mcp.deniedDone"));
      } else if (result.delivery === "direct") {
        toast.success(t("luchikey.mcp.deliveryDirect"));
      } else if (result.delivery === "toolError") {
        toast.error(t("luchikey.mcp.deliveryToolError"));
      } else if (result.grantRevoked) {
        toast.warning(t("luchikey.mcp.deliveryToolGoneRevoked"));
      } else {
        toast.error(t("luchikey.mcp.deliveryToolGonePendingRevoke"));
      }
      if (mountedRef.current) onForceClose();
    } catch (err) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      reportError(err);
      setError(relayErrorMessage(t, err));
    } finally {
      busyInFlightRef.current = false;
      if (mountedRef.current) onBusyChange(false);
    }
  };

  if (!preview) {
    return (
      <DialogForm
        onSubmit={(event) => void inspectLink(event)}
        actions={
          <DialogActions>
            <PillButton variant="muted" disabled={busy} onClick={onClose}>
              {t("common.cancel")}
            </PillButton>
            <PillButton
              type="submit"
              icon={KeyRound}
              loading={busy}
              disabled={!link.trim()}
            >
              {busy ? t("luchikey.mcp.parsing") : t("luchikey.mcp.parseLink")}
            </PillButton>
          </DialogActions>
        }
      >
        <FormField id={linkId} label={t("luchikey.mcp.linkLabel")}>
          {(aria) => (
            <Input
              {...aria}
              autoFocus
              readOnly={busy}
              className={FIELD_CLASS}
              placeholder={t("luchikey.mcp.linkPlaceholder")}
              value={link}
              onChange={(event) => {
                setLink(event.target.value);
                setError(null);
              }}
            />
          )}
        </FormField>
        {error && <FormErrorAlert>{error}</FormErrorAlert>}
      </DialogForm>
    );
  }

  return (
    <DialogForm
      onSubmit={(event) => {
        event.preventDefault();
        void submitDecision(true);
      }}
      actions={
        <DialogActions>
          <PillButton
            variant="muted"
            disabled={busy}
            onClick={() => void submitDecision(false)}
          >
            {t("luchikey.mcp.denyAction")}
          </PillButton>
          <PillButton type="submit" loading={busy}>
            {busy
              ? t("luchikey.mcp.submitting")
              : t("luchikey.mcp.approveAction")}
          </PillButton>
        </DialogActions>
      }
    >
      <div className="flex flex-col gap-2 rounded-[16px] border border-[var(--lk-line)] bg-[var(--lk-page)] p-3.5 text-[13px]">
        <PreviewRow
          label={t("luchikey.mcp.clientLabel")}
          value={preview.clientName}
        />
        <PreviewRow
          label={t("luchikey.mcp.clientIdLabel")}
          value={preview.clientIdShort}
          mono
        />
        <PreviewRow
          label={t("luchikey.mcp.callbackLabel")}
          value={preview.redirectOrigin}
          mono
        />
        <PreviewRow
          label={t("luchikey.mcp.accountLabel")}
          value={preview.email}
        />
      </div>
      <div className="flex items-start gap-2.5 rounded-[14px] border border-[var(--lk-line)] px-3 py-2.5">
        <Checkbox
          id={readOnlyId}
          checked={readOnly}
          disabled={busy}
          onCheckedChange={(checked) => setReadOnly(checked === true)}
          className="mt-0.5"
        />
        <div className="min-w-0 flex-1">
          <Label
            htmlFor={readOnlyId}
            className="text-[13px] font-bold leading-5 text-[var(--lk-ink-1)]"
          >
            {t("luchikey.mcp.readOnlyLabel")}
          </Label>
          <p className="m-0 mt-0.5 text-[12px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.mcp.readOnlyHint")}
          </p>
        </div>
      </div>
      {!readOnly && (
        <NoticeBox tone="warn">{t("luchikey.mcp.readWriteNotice")}</NoticeBox>
      )}
      {adminUser && (
        <div data-testid="lk-mcp-admin-scope-note">
          <NoticeBox>{t("luchikey.mcp.adminScopeNote")}</NoticeBox>
        </div>
      )}
      {error && <FormErrorAlert>{error}</FormErrorAlert>}
    </DialogForm>
  );
}

function PreviewRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="shrink-0 text-[12px] text-[var(--lk-ink-3)]">
        {label}
      </span>
      <span
        title={value}
        className={cn(
          "min-w-0 truncate font-semibold text-[var(--lk-ink-1)]",
          mono && "lk-num font-mono text-[12px]",
        )}
      >
        {value}
      </span>
    </div>
  );
}
