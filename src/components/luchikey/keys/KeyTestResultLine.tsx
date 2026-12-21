import { useContext } from "react";
import { useTranslation } from "react-i18next";
import {
  CircleAlert,
  CircleCheck,
  LoaderCircle,
  RotateCw,
  Wrench,
  X,
} from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { navigateInApp } from "@/components/luchikey/appNavigation";
import { PaymentCenterContext } from "@/components/luchikey/wallet/payment/PaymentCenterContext";
import { cn } from "@/lib/utils";
import { ContactSupportLink } from "../support/contact/ContactSupportLink";
import {
  keyTestMessage,
  keyTestRepairAction,
  keyTestSupportDetail,
  type KeyTestRepairAction,
  type KeyTestState,
} from "./keyTestModel";

interface KeyTestResultLineProps {
  apiKey: { id: number; name: string };
  state: KeyTestState;
  onRetry: () => void;
  /** 关掉这条结果；不给时没有关闭按钮（新建成功那一步） */
  onDismiss?: () => void;
  /** 上下文 1-click 修复（启用、续期、换分组、检查 IP、调整额度等） */
  onRepair?: (action: KeyTestRepairAction) => void;
  /** 账户可用余额（为 0 时在连通成功结果下提醒去充值） */
  accountBalance?: number;
  className?: string;
}

/**
 * 「测试连接」的结果，就地显示在 Key 下面：在测时转圈；通了是绿色的一行（注明不查余额、额度，
 * 并展示示例模型 / 0 模型或 $0 余额告警）；没通是琥珀色的一行，带 1-click 修复、「再测一次」和「联系客服」。
 */
export function KeyTestResultLine({
  apiKey,
  state,
  onRetry,
  onDismiss,
  onRepair,
  accountBalance,
  className,
}: KeyTestResultLineProps) {
  const { t } = useTranslation();
  const paymentCenter = useContext(PaymentCenterContext);
  const openTopUp = () => {
    if (paymentCenter) {
      paymentCenter.openTopUp();
    } else {
      navigateInApp("lkWallet");
    }
  };
  if (state.phase === "idle") return null;
  const message = keyTestMessage(t, state);
  const running = state.phase === "running";
  const ok = message?.ok === true;
  const result = state.phase === "done" ? state.result : null;
  const models = result?.models ?? [];
  const resolvedModelCount =
    typeof result?.modelCount === "number"
      ? result.modelCount
      : models.length > 0
        ? models.length
        : undefined;
  const zeroModels = ok && resolvedModelCount === 0;
  const zeroBalance =
    ok &&
    !zeroModels &&
    typeof accountBalance === "number" &&
    Number.isFinite(accountBalance) &&
    accountBalance <= 0;
  const repairAction: KeyTestRepairAction | null = result
    ? (keyTestRepairAction(result) ?? (zeroBalance ? "topUp" : null))
    : null;

  const triggerRepair = (action: KeyTestRepairAction) => {
    if (action === "topUp") {
      if (onRepair) {
        onRepair(action);
      } else {
        openTopUp();
      }
      return;
    }
    if (action === "checkNetwork") {
      if (onRepair) {
        onRepair(action);
      } else {
        navigateInApp("lkStatus");
      }
      return;
    }
    onRepair?.(action);
  };

  const canHandleRepair =
    repairAction !== null &&
    (Boolean(onRepair) ||
      repairAction === "topUp" ||
      repairAction === "checkNetwork");

  const Icon = running
    ? LoaderCircle
    : ok && !zeroModels
      ? CircleCheck
      : CircleAlert;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid={`lk-key-test-${apiKey.id}`}
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[14px] px-3 py-2 text-[12.5px] leading-[18px]",
        running
          ? "bg-[var(--lk-fill)] text-[var(--lk-ink-2)]"
          : ok && !zeroModels
            ? "bg-[var(--lk-status-ok-bg)] text-[var(--lk-status-ok-fg)]"
            : "bg-[var(--lk-status-warn-bg)] text-[var(--lk-status-warn-fg)]",
        className,
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "lk-icon h-4 w-4 shrink-0",
          running && "motion-safe:animate-spin",
        )}
      />
      <div className="min-w-0 flex-[1_1_220px]">
        <p className="m-0 font-semibold">
          {running ? t("luchikey.keyTools.test.running") : message?.text}
        </p>
        {ok && !zeroModels && (
          <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
            {t("luchikey.keyTools.test.okNote")}
          </p>
        )}
        {ok && models.length > 0 && (
          <p className="m-0 mt-0.5 truncate font-mono text-[11.5px] text-[var(--lk-ink-2)]">
            {t("luchikey.keyTools.test.sampleModels", {
              models: `${models.slice(0, 3).join(", ")}${models.length > 3 ? ` +${models.length - 3}` : ""}`,
            })}
          </p>
        )}
        {zeroModels && (
          <p className="m-0 mt-0.5 text-[12px] font-medium">
            {t("luchikey.keyTools.test.zeroModelsHint")}
          </p>
        )}
        {zeroBalance && (
          <p className="m-0 mt-0.5 text-[12px] font-medium text-[var(--lk-status-warn-fg)]">
            {t("luchikey.keyTools.test.zeroBalanceHint")}
          </p>
        )}
      </div>
      {!running && (canHandleRepair || !ok) && (
        <div className="flex flex-wrap items-center gap-2">
          {canHandleRepair && repairAction && (
            <PillButton
              variant="white"
              size="sm"
              icon={Wrench}
              onClick={() => triggerRepair(repairAction)}
            >
              {t(`luchikey.keyTools.test.repair.${repairAction}`)}
            </PillButton>
          )}
          {!ok && (
            <>
              <PillButton
                variant="white"
                size="sm"
                icon={RotateCw}
                onClick={onRetry}
              >
                {t("luchikey.keyTools.test.retry")}
              </PillButton>
              <ContactSupportLink
                topic={t("luchikey.keyTools.test.supportTopic")}
                detail={keyTestSupportDetail(t, apiKey, state)}
              />
            </>
          )}
        </div>
      )}
      {!running && onDismiss && (
        <button
          type="button"
          aria-label={t("luchikey.keyTools.test.dismiss")}
          onClick={onDismiss}
          className="ms-auto flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-window-hover)] hover:text-[var(--lk-ink-1)]"
        >
          <X aria-hidden="true" className="lk-icon h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
