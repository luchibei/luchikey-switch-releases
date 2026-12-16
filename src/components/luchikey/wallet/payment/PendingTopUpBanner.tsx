import { useTranslation } from "react-i18next";
import { Clock } from "lucide-react";
import { PillButton, RoundBadge } from "@/components/luchikey/kit";
import { formatPayAmount } from "@/lib/luchikey/payment";
import { methodLabel } from "./paymentText";
import type { PendingTopUpMatch } from "./usePendingTopUp";

/** 充值第一步顶部的「还有未付完的订单」提示横条 */
export function PendingTopUpBanner({
  match,
  onResume,
  onDismiss,
  onOpenOrders,
}: {
  match: PendingTopUpMatch;
  onResume: () => void;
  onDismiss: () => void;
  onOpenOrders: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { latest, count } = match;
  const amount = formatPayAmount(
    latest.order.payAmount,
    latest.order.currency,
    locale,
  );
  const method = methodLabel(t, latest.order.paymentType);

  const text =
    count === 1
      ? latest.minutesLeft < 1
        ? t("luchikey.pay.pendingOneSoon", { amount, method })
        : t("luchikey.pay.pendingOne", {
            amount,
            method,
            minutes: latest.minutesLeft,
          })
      : t("luchikey.pay.pendingMany", { count, amount, method });

  return (
    <div
      role="status"
      className="lk-panel flex flex-wrap items-center gap-2.5 px-3.5 py-2.5"
    >
      <RoundBadge icon={Clock} tone="amber" size={28} />
      <p className="lk-num m-0 min-w-0 flex-[1_1_200px] text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
        {text}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <PillButton size="sm" onClick={onResume}>
          {t("luchikey.pay.resumePending")}
        </PillButton>
        <PillButton variant="link" size="sm" onClick={onDismiss}>
          {t("luchikey.pay.dismissPending")}
        </PillButton>
        {count > 1 && (
          <PillButton variant="link" size="sm" onClick={onOpenOrders}>
            {t("luchikey.pay.openPendingOrders")}
          </PillButton>
        )}
      </div>
    </div>
  );
}
