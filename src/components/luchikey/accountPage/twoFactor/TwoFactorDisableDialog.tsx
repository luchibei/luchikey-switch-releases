import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { ShieldOff } from "lucide-react";
import { DialogHeading, NARROW_DIALOG_CLASS } from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { totpApi, type TotpIdentity } from "@/lib/api/relayTotp";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { IdentityStep } from "./IdentityStep";
import { StepNotice } from "./StepNotice";
import {
  hasReason,
  useTotpDialogExit,
  type TotpDialogProps,
} from "./totpDialog";

/**
 * 关闭两步验证：先说清楚关了以后登录只要密码，再验明身份。网关关闭时只要身份，不要动态码
 * （这里照实说，不另外要码：本机多要一次码挡不住任何人）。
 */
export function TwoFactorDisableDialog({
  onClose,
  onCloseAutoFocus,
}: TotpDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const { close, leaveBecause } = useTotpDialogExit(onClose);

  const disable = async (identity: TotpIdentity) => {
    const target = captureProfileTarget(queryClient);
    try {
      await totpApi.disable(identity);
    } catch (error) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      // 已经关了（在网页上关的）：刷新后关掉，说一声
      if (!hasReason(error, "TOTP_NOT_SETUP")) throw error;
      leaveBecause(error);
      return;
    }
    if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
      return;
    }
    toast.success(t("luchikey.twoFactor.disable.done"));
    close(true);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent
        className={cn(NARROW_DIALOG_CLASS, "flex max-h-[90vh] flex-col")}
        data-testid="lk-totp-disable-dialog"
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeading
          icon={ShieldOff}
          tone="amber"
          title={t("luchikey.twoFactor.disable.title")}
          description={
            <>
              <span>{t("luchikey.twoFactor.disable.hint")}</span>
              <span className="sr-only">
                {" "}
                {t("luchikey.twoFactor.disable.warning")}
              </span>
            </>
          }
        />
        <IdentityStep
          submitLabel={t("luchikey.twoFactor.disable.confirm")}
          submitVariant="danger"
          onVerify={disable}
          onCancel={() => close()}
          onBusyChange={setBusy}
          lead={
            <StepNotice>
              <p className="m-0">{t("luchikey.twoFactor.disable.warning")}</p>
              <p className="m-0">{t("luchikey.twoFactor.disable.noCode")}</p>
            </StepNotice>
          }
        />
      </DialogContent>
    </Dialog>
  );
}
