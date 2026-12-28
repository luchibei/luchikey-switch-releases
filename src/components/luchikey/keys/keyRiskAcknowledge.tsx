import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { BellOff } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { keyRiskApi, type KeyRiskNotice } from "@/lib/api/relayKeyRisk";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import { isNotFoundError, markAcknowledged } from "./keyRiskModel";

interface KeyRiskAcknowledgeProps {
  notice: KeyRiskNotice;
  /**
   * 网关已经记上「知晓」（缓存里的这一条同时标上）：这个按钮跟着就没了，提醒卡把焦点挪到下一条
   * 待处理的、或者标题上
   */
  onAcknowledged: (notice: KeyRiskNotice) => void;
}

/**
 * 一条提醒的「我已知晓」：点一下先展开一句说明和「确认知晓」，确认了才发（带看到时的
 * generation）。成功：这一条马上变成淡显的「已知晓」（风险还在，所以不消失），再重新取一次；
 * 网关回 404：这条提醒在那边已经变了，收起确认、焦点回到「我已知晓」上，重新取、提示一句，按新的再决定。
 */
export function KeyRiskAcknowledge({
  notice,
  onAcknowledged,
}: KeyRiskAcknowledgeProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const hintId = useId();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // 「取消」、网关回 404 之后焦点回到「我已知晓」上，用键盘的人不会丢了位置
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (confirming || !restoreFocus.current) return;
    restoreFocus.current = false;
    buttonRef.current?.focus();
  }, [confirming]);

  const refetchNotices = () =>
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.keyRisks });

  const collapse = () => {
    restoreFocus.current = true;
    setConfirming(false);
  };

  const acknowledge = async () => {
    if (busy) return;
    const target = captureProfileTarget(queryClient);
    setBusy(true);
    try {
      await keyRiskApi.acknowledge({
        id: notice.id,
        generation: notice.generation,
      });
      if (!isSameSessionTarget(queryClient, target)) return;
      // 网关已经记上了：缓存里先标成已知晓（这一条马上变成「已知晓」），告诉提醒卡挪焦点，再重新取一次
      queryClient.setQueryData<KeyRiskNotice[]>(
        relayQueryKeys.keyRisks,
        (current) =>
          markAcknowledged(current, notice.id, new Date().toISOString()),
      );
      onAcknowledged(notice);
      toast.success(t("luchikey.keyRisk.acknowledged"));
      refetchNotices();
    } catch (error) {
      if (!isSameSessionTarget(queryClient, target)) return;
      if (isNotFoundError(error)) {
        // 这条在网关那边已经变了（又扫到一次、已解除）：按新的重新显示
        collapse();
        toast.info(t("luchikey.keyRisk.stale"));
        refetchNotices();
      } else {
        // 确认框留着，点一下就能再试
        toast.error(
          t("luchikey.keyRisk.acknowledgeFailed", {
            error: relayErrorMessage(t, error),
          }),
        );
        reportError(error);
      }
    } finally {
      setBusy(false);
    }
  };

  if (!confirming) {
    return (
      <PillButton
        ref={buttonRef}
        size="sm"
        variant="soft"
        icon={BellOff}
        className="self-start"
        // 提醒卡按这个找下一条的「我已知晓」（挪焦点用）
        data-key-risk-acknowledge=""
        onClick={() => setConfirming(true)}
      >
        {t("luchikey.keyRisk.acknowledge")}
      </PillButton>
    );
  }

  return (
    <div
      role="group"
      aria-labelledby={hintId}
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2"
    >
      <p
        id={hintId}
        className="m-0 min-w-0 flex-[1_1_200px] text-[12.5px] font-medium leading-[18px] text-[var(--lk-status-warn-fg)]"
      >
        {t("luchikey.keyRisk.acknowledgeHint")}
      </p>
      <span className="ms-auto flex shrink-0 items-center gap-1.5">
        <PillButton
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={collapse}
        >
          {t("luchikey.keyRisk.cancel")}
        </PillButton>
        <PillButton
          size="sm"
          // 展开后焦点放在「确认知晓」上：读屏会连同上面那句说明一起念
          autoFocus
          loading={busy}
          onClick={() => void acknowledge()}
        >
          {t("luchikey.keyRisk.acknowledgeConfirm")}
        </PillButton>
      </span>
    </div>
  );
}
