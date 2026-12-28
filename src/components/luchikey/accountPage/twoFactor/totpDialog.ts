import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { isRelayError } from "@/lib/api/relayAccount";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { relayQueryKeys } from "../../account/queries";
import { useRelayErrorReporter } from "../../account/RelayAccountProvider";

/**
 * 开启、关闭、重新生成恢复码三个对话框共用的部分：参数、认网关原因码、关掉时刷新状态。
 */

export interface TotpDialogProps {
  /**
   * 关掉对话框。`changed`：两步验证开了或关了（这一行的按钮换了一组），焦点回到这一行本身，
   * 不回到已经没有了的按钮
   */
  onClose: (changed?: boolean) => void;
  /** 关掉以后焦点去哪儿（由这一行决定） */
  onCloseAutoFocus: (event: Event) => void;
}

/** 网关回的原因码是不是其中之一 */
export function hasReason(error: unknown, ...reasons: string[]): boolean {
  return (
    isRelayError(error) &&
    typeof error.reason === "string" &&
    reasons.includes(error.reason)
  );
}

/** 动态码不对（网关的原因码，或本机就认出格式不对） */
export function isWrongTotpCode(error: unknown): boolean {
  return (
    hasReason(error, "TOTP_INVALID_CODE") ||
    (isRelayError(error) && error.kind === "twoFactorInvalid")
  );
}

/**
 * `refresh`：重新查两步验证的状态。`close`：关掉对话框，顺带刷新一次（中途出错时网关那边
 * 可能已经变了，比如开启的回应在路上丢了）。`leaveBecause`：网关说状态已经变了（在网页上开过、
 * 关过，或站点关了这个功能），这一次做不下去：说一声原因，刷新后关掉。
 */
export function useTotpDialogExit(onClose: TotpDialogProps["onClose"]) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.totpStatus });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.profile });
  }, [queryClient]);

  const close = useCallback(
    (changed = false) => {
      refresh();
      onClose(changed);
    },
    [refresh, onClose],
  );

  const leaveBecause = useCallback(
    (error: unknown) => {
      reportError(error);
      toast.info(relayErrorMessage(t, error));
      close(true);
    },
    [reportError, t, close],
  );

  return { refresh, close, leaveBecause };
}
