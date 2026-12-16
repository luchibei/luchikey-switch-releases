import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, ShieldCheck } from "lucide-react";
import { DialogHeading } from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { Profile } from "@/lib/api/relayProfile";
import {
  totpApi,
  type TotpIdentity,
  type TotpSetup,
} from "@/lib/api/relayTotp";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { IdentityStep } from "./IdentityStep";
import { RecoveryCodesStep } from "./RecoveryCodesStep";
import { ScanStep } from "./ScanStep";
import { StepNotice } from "./StepNotice";
import {
  hasReason,
  useTotpDialogExit,
  type TotpDialogProps,
} from "./totpDialog";

/** 扫码那一步要放二维码和手动添加的说明，比只有表单的对话框宽一点；三步同宽，换步时不跳 */
const SETUP_DIALOG_CLASS = "flex max-h-[90vh] max-w-[560px] flex-col";

/**
 * 开启的三步。密钥、二维码地址、`setupToken` 只在 `scan` 里，恢复码只在 `codes` 里：换步、过期、
 * 关掉对话框（整个卸载）时就没了，不进查询缓存、不存本地。
 */
type SetupPhase =
  | { kind: "identity"; notice: string | null }
  | { kind: "scan"; setup: TotpSetup; expiresAt: number }
  | { kind: "codes"; codes: readonly string[] };

/**
 * 开启两步验证：验明身份 → 扫码并输入 6 位动态码 → 存好恢复码。恢复码那一步、请求在路上时
 * 关不掉（开启可能已经成功了，恢复码只给这一次）。
 */
export function TwoFactorSetupDialog({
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
  const [phase, setPhase] = useState<SetupPhase>({
    kind: "identity",
    notice: null,
  });
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const { refresh, close, leaveBecause } = useTotpDialogExit(onClose);
  const locked = busy || phase.kind === "codes";

  const startSetup = async (identity: TotpIdentity) => {
    const target = captureProfileTarget(queryClient);
    try {
      const setup = await totpApi.setup(identity);
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      setPhase({
        kind: "scan",
        setup,
        expiresAt: Date.now() + setup.expiresInSeconds * 1000,
      });
    } catch (error) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      // 在别处已经开了、站点关了这个功能：这次做不下去，刷新状态后关掉
      if (!hasReason(error, "TOTP_ALREADY_ENABLED", "TOTP_NOT_ENABLED")) {
        throw error;
      }
      leaveBecause(error);
    }
  };

  // 过期了：密钥和 setupToken 跟着扫码那一步一起丢掉，回到第一步重新要一个
  const expire = useCallback(
    () =>
      setPhase({
        kind: "identity",
        notice: t("luchikey.twoFactor.setup.expired"),
      }),
    [t],
  );

  const showCodes = (codes: string[]) => {
    // 已经开了：这一行先刷新（对话框还要停在恢复码上）
    refresh();
    setPhase({ kind: "codes", codes });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !locked) close();
      }}
    >
      <DialogContent
        className={SETUP_DIALOG_CLASS}
        data-testid="lk-totp-setup-dialog"
        onEscapeKeyDown={(event) => {
          if (locked) event.preventDefault();
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <SetupHeading phase={phase.kind} />
        {phase.kind === "identity" && (
          <IdentityStep
            submitLabel={t("luchikey.twoFactor.next")}
            onVerify={startSetup}
            onCancel={() => close()}
            onBusyChange={setBusy}
            lead={
              phase.notice ? (
                <StepNotice live>{phase.notice}</StepNotice>
              ) : undefined
            }
          />
        )}
        {phase.kind === "scan" && (
          <ScanStep
            setup={phase.setup}
            expiresAt={phase.expiresAt}
            email={email}
            onEnabled={showCodes}
            onExpired={expire}
            onAlreadyEnabled={leaveBecause}
            onCancel={() => close()}
            onBusyChange={setBusy}
          />
        )}
        {phase.kind === "codes" && (
          <RecoveryCodesStep
            codes={phase.codes}
            email={email}
            onDone={() => close(true)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function SetupHeading({ phase }: { phase: SetupPhase["kind"] }) {
  const { t } = useTranslation();
  if (phase === "codes") {
    return (
      <DialogHeading
        icon={KeyRound}
        tone="green"
        title={t("luchikey.twoFactor.setup.codesTitle")}
        description={t("luchikey.twoFactor.setup.codesHint")}
      />
    );
  }
  return (
    <DialogHeading
      icon={ShieldCheck}
      tone="blue"
      title={t("luchikey.twoFactor.setup.title")}
      description={
        phase === "scan"
          ? t("luchikey.twoFactor.setup.scanHint")
          : t("luchikey.twoFactor.setup.identityHint")
      }
    />
  );
}
