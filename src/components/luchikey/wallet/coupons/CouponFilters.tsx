import { useTranslation } from "react-i18next";
import { PillButton } from "@/components/luchikey/kit";
import type { CouponStatus } from "@/lib/api/relayCoupons";
import { cn } from "@/lib/utils";
import { useCouponCount } from "./couponQueries";

/** 六个筛选：可用 · 锁定中 · 已使用 · 已过期 · 已作废 · 全部（前五个就是网关的状态名） */
export const COUPON_TABS = [
  "available",
  "reserved",
  "used",
  "expired",
  "revoked",
  "all",
] as const;
export type CouponTab = (typeof COUPON_TABS)[number];

/** 网关查询用的状态：「全部」不带状态 */
export const tabStatus = (tab: CouponTab): CouponStatus | null =>
  tab === "all" ? null : tab;

/** 能换行的筛选胶囊（6 个在最窄的窗口里也放得下）：选中的用藏青 */
export function CouponFilterChips({
  value,
  onChange,
}: {
  value: CouponTab;
  onChange: (tab: CouponTab) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="group"
      aria-label={t("luchikey.coupons.section.tabs")}
      className="flex flex-wrap gap-1.5"
    >
      {COUPON_TABS.map((tab) => (
        <button
          key={tab}
          type="button"
          aria-pressed={value === tab}
          onClick={() => onChange(tab)}
          className={cn(
            "h-8 rounded-full px-3.5 text-[12.5px] font-bold motion-safe:transition-colors",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]",
            value === tab
              ? "bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
              : "bg-[var(--lk-fill)] text-[var(--lk-ink-2)] hover:bg-[var(--lk-fill-hover)]",
          )}
        >
          {t(`luchikey.coupons.tabs.${tab}`)}
        </button>
      ))}
    </div>
  );
}

/**
 * 「可用」下面：另有几张券锁在待支付订单里（它们不在「可用」里，用户容易以为券没了）。
 * 只在「可用」显示时才查（取一条看总数）；没有就不画。
 */
export function ReservedNotice({
  enabled,
  onView,
}: {
  enabled: boolean;
  onView: () => void;
}) {
  const { t } = useTranslation();
  const count = useCouponCount("reserved", enabled).data ?? 0;
  if (!enabled || count <= 0) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12.5px] leading-[18px] text-[var(--lk-status-warn-fg)]"
    >
      <span className="min-w-0 flex-[1_1_220px]">
        {t("luchikey.coupons.section.reservedNotice", { count })}
      </span>
      <PillButton size="sm" variant="link" onClick={onView}>
        {t("luchikey.coupons.section.reservedView")}
      </PillButton>
    </div>
  );
}
