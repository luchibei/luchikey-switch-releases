import { useTranslation } from "react-i18next";
import {
  CircleAlert,
  CircleCheck,
  LoaderCircle,
  RotateCw,
  X,
} from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { cn } from "@/lib/utils";
import { ContactSupportLink } from "../support/contact/ContactSupportLink";
import {
  keyTestMessage,
  keyTestSupportDetail,
  type KeyTestState,
} from "./keyTestModel";

interface KeyTestResultLineProps {
  apiKey: { id: number; name: string };
  state: KeyTestState;
  onRetry: () => void;
  /** 关掉这条结果；不给时没有关闭按钮（新建成功那一步） */
  onDismiss?: () => void;
  className?: string;
}

/**
 * 「测试连接」的结果，就地显示在 Key 下面：在测时转圈；通了是绿色的一行（注明不查余额、额度）；
 * 没通是琥珀色的一行，带「再测一次」和「联系客服」（带上 Key 的名字和原因，不带 Key）。
 */
export function KeyTestResultLine({
  apiKey,
  state,
  onRetry,
  onDismiss,
  className,
}: KeyTestResultLineProps) {
  const { t } = useTranslation();
  if (state.phase === "idle") return null;
  const message = keyTestMessage(t, state);
  const running = state.phase === "running";
  const ok = message?.ok === true;
  const Icon = running ? LoaderCircle : ok ? CircleCheck : CircleAlert;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid={`lk-key-test-${apiKey.id}`}
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[14px] px-3 py-2 text-[12.5px] leading-[18px]",
        running
          ? "bg-[var(--lk-fill)] text-[var(--lk-ink-2)]"
          : ok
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
        {ok && (
          <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
            {t("luchikey.keyTools.test.okNote")}
          </p>
        )}
      </div>
      {!running && !ok && (
        <div className="flex flex-wrap items-center gap-2">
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
