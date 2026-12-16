import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, ListRestart } from "lucide-react";
import { DialogHeading, NARROW_DIALOG_CLASS } from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { Profile } from "@/lib/api/relayProfile";
import {
  RECOVERY_CODE_COUNT,
  totpApi,
  type TotpIdentity,
} from "@/lib/api/relayTotp";
import { cn } from "@/lib/utils";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { IdentityStep } from "./IdentityStep";
import { RecoveryCodesStep } from "./RecoveryCodesStep";
import { StepNotice } from "./StepNotice";
import {
  hasReason,
  useTotpDialogExit,
  type TotpDialogProps,
} from "./totpDialog";

type RegeneratePhase =
  | { kind: "identity" }
  | { kind: "codes"; codes: readonly string[] };

/**
 * 重新生成恢复码：先说清楚旧的全部作废，验明身份后网关换一组新的，接着和开启时一样存好恢复码
 * （那一步关不掉）。新码只在这个对话框的状态里，点「完成」就没了。
 */
export function RegenerateCodesDialog({
  onClose,
  onCloseAutoFocus,
}: TotpDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { status } = useRelayAccount();
  const cachedProfile = queryClient.getQueryData<Profile>(
    relayQueryKeys.profile,
  );
  const email = cachedProfile
    ? cachedProfile.emailBound
      ? cachedProfile.email
      : cachedProfile.username
    : (status?.user?.email ?? "");
  const [phase, setPhase] = useState<RegeneratePhase>({ kind: "identity" });
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const { refresh, close, leaveBecause } = useTotpDialogExit(onClose);
  // 旧码已经作废了：新码存好之前不能关
  const locked = busy || phase.kind === "codes";

  const regenerate = async (identity: TotpIdentity) => {
    const target = captureProfileTarget(queryClient);
    try {
      const codes = await totpApi.regenerate(identity);
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      refresh();
      setPhase({ kind: "codes", codes });
    } catch (error) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      // 两步验证已经关了或者站点暂停了该功能：刷新状态后关掉
      if (!hasReason(error, "TOTP_NOT_SETUP", "TOTP_NOT_ENABLED")) throw error;
      leaveBecause(error);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !locked) close();
      }}
    >
      <DialogContent
        className={cn(NARROW_DIALOG_CLASS, "flex max-h-[90vh] flex-col")}
        data-testid="lk-totp-regenerate-dialog"
        onEscapeKeyDown={(event) => {
          if (locked) event.preventDefault();
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {phase.kind === "identity" ? (
          <>
            <DialogHeading
              icon={ListRestart}
              tone="amber"
              title={t("luchikey.twoFactor.regenerate.title")}
              description={
                <>
                  <span>
                    {t("luchikey.twoFactor.regenerate.hint", {
                      n: RECOVERY_CODE_COUNT,
                    })}
                  </span>
                  <span className="sr-only">
                    {" "}
                    {t("luchikey.twoFactor.regenerate.warning")}
                  </span>
                </>
              }
            />
            <IdentityStep
              submitLabel={t("luchikey.twoFactor.regenerate.confirm")}
              onVerify={regenerate}
              onCancel={() => close()}
              onBusyChange={setBusy}
              lead={
                <StepNotice>
                  {t("luchikey.twoFactor.regenerate.warning")}
                </StepNotice>
              }
            />
          </>
        ) : (
          <>
            <DialogHeading
              icon={KeyRound}
              tone="green"
              title={t("luchikey.twoFactor.regenerate.codesTitle")}
              description={t("luchikey.twoFactor.regenerate.codesHint")}
            />
            <RecoveryCodesStep
              codes={phase.codes}
              email={email}
              onDone={() => close()}
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
