import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ShieldAlert, TriangleAlert } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import type { QqBindingState } from "@/lib/api/relayQqBot";

type QqPending = NonNullable<QqBindingState["pending"]>;

/**
 * 群里有人用绑定码认领了这个账号（琥珀色的卡）：昵称、QQ 身份和群的 OpenID 都按原样等宽显示，
 * 让用户核对确实是自己的 QQ 再确认。昵称谁都能改成别人的样子，所以下面明说：不是自己就别确认，
 * 重新生成绑定码让旧码作废。确认的是卡上显示的这个身份（`memberId`），网关那边对不上会拒绝。
 */
export function QqPendingCard({
  pending,
  confirming,
  disabled,
  error,
  onConfirm,
}: {
  pending: QqPending;
  /** 正在确认（按钮转圈） */
  confirming: boolean;
  /** 别的操作正在进行 */
  disabled: boolean;
  /** 确认失败的提示（放在按钮下面） */
  error?: ReactNode;
  onConfirm: (memberId: string) => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const none = t("luchikey.qqBot.noValue");

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      data-testid="lk-qq-pending"
      className="flex flex-col gap-2.5 rounded-[var(--lk-radius-panel)] bg-[var(--lk-status-warn-bg)] p-3"
    >
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          className="lk-shadow-card flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--lk-page)] text-[var(--lk-status-warn-fg)]"
        >
          <ShieldAlert className="lk-icon h-[17px] w-[17px]" />
        </span>
        <h3
          id={titleId}
          className="m-0 min-w-0 text-[14px] font-extrabold leading-5 text-[var(--lk-status-warn-fg)]"
        >
          {t("luchikey.qqBot.pendingTitle")}
        </h3>
      </div>
      <p className="m-0 px-0.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
        {t("luchikey.qqBot.pendingHint")}
      </p>
      <dl className="lk-shadow-card m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-[16px] bg-[var(--lk-page)] px-3.5 py-3 text-[12.5px] leading-[18px]">
        <IdentityField label={t("luchikey.qqBot.nickname")}>
          {pending.nickname || none}
        </IdentityField>
        <IdentityField label={t("luchikey.qqBot.memberId")}>
          {pending.memberId}
        </IdentityField>
        <IdentityField label={t("luchikey.qqBot.groupId")}>
          {pending.groupId || none}
        </IdentityField>
      </dl>
      <p className="m-0 flex items-start gap-2 px-0.5 text-[12.5px] font-semibold leading-[18px] text-[var(--lk-status-warn-fg)]">
        <TriangleAlert
          aria-hidden="true"
          className="lk-icon mt-px h-4 w-4 shrink-0"
        />
        <span className="min-w-0">{t("luchikey.qqBot.pendingWarn")}</span>
      </p>
      <PillButton
        className="self-start"
        loading={confirming}
        disabled={disabled}
        onClick={() => onConfirm(pending.memberId)}
      >
        {t("luchikey.qqBot.confirm")}
      </PillButton>
      {error}
    </div>
  );
}

/** 一项身份信息：网关给的原文，等宽、长串随处换行 */
function IdentityField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <>
      <dt className="text-[var(--lk-ink-3)]">{label}</dt>
      <dd className="m-0 min-w-0 break-all font-mono font-semibold text-[var(--lk-ink-1)]">
        {children}
      </dd>
    </>
  );
}
