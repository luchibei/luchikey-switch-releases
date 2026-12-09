import { useTranslation } from "react-i18next";
import { ShieldAlert } from "lucide-react";
import { StatusPill, type StatusTone } from "@/components/luchikey/kit";
import { useAcknowledgedKeyRiskCount } from "./keyRiskQuery";

interface KeyRiskBadgeProps {
  keyId: number;
  /** 这把 Key 有几条还没知晓的风险提醒（页面算好传进来） */
  count: number;
  /** 这把 Key 有几条已知晓但未解除的风险提醒（页面级 Map O(1) 查好传入，避免每行重复订阅查询） */
  acknowledgedCount?: number;
}

function KeyRiskBadgeView({
  count,
  acknowledged,
}: {
  count: number;
  acknowledged: number;
}) {
  const { t } = useTranslation();
  const badge: { tone: StatusTone; label: string } | null =
    count > 0
      ? {
          tone: "warn",
          label: t("luchikey.keyRisk.rowBadgeLabel", { count }),
        }
      : acknowledged > 0
        ? {
            tone: "off",
            label: t("luchikey.keyRisk.rowBadgeSeenLabel", {
              count: acknowledged,
            }),
          }
        : null;
  if (!badge) return null;
  return (
    <StatusPill
      tone={badge.tone}
      icon={ShieldAlert}
      role="img"
      aria-label={badge.label}
      title={badge.label}
    >
      {t("luchikey.keyRisk.rowBadge")}
    </StatusPill>
  );
}

function KeyRiskBadgeWithQuery({
  keyId,
  count,
}: {
  keyId: number;
  count: number;
}) {
  const acknowledged = useAcknowledgedKeyRiskCount(keyId);
  return <KeyRiskBadgeView count={count} acknowledged={acknowledged} />;
}

/**
 * Key 卡名字旁边的「风险」（详情在页面顶上的提醒卡里）：有还没知晓的提醒时是琥珀色；都知晓过、
 * 网关那边还没解除时是灰色，不消失（知晓只是停掉提醒邮件，风险还在）。读屏念的是完整的一句
 * （几条、什么状态、在哪看），鼠标悬停也能看到。都没有时不显示。
 */
export function KeyRiskBadge({
  keyId,
  count,
  acknowledgedCount,
}: KeyRiskBadgeProps) {
  if (acknowledgedCount !== undefined) {
    return <KeyRiskBadgeView count={count} acknowledged={acknowledgedCount} />;
  }
  return <KeyRiskBadgeWithQuery keyId={keyId} count={count} />;
}
