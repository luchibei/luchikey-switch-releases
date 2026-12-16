import { useTranslation } from "react-i18next";
import { ChipGroup, PillButton } from "@/components/luchikey/kit";
import type { CouponStatus } from "@/lib/api/relayCoupons";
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

/** 能换行的筛选胶囊（6 个在最窄的窗口里也放得下）：选中的用藏青、带对勾 */
export function CouponFilterChips({
  value,
  onChange,
}: {
  value: CouponTab;
  onChange: (tab: CouponTab) => void;
}) {
  const { t } = useTranslation();
  return (
    <ChipGroup<CouponTab>
      ariaLabel={t("luchikey.coupons.section.tabs")}
      size="md"
      value={value}
      onChange={onChange}
      options={COUPON_TABS.map((tab) => ({
        value: tab,
        label: t(`luchikey.coupons.tabs.${tab}`),
      }))}
    />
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
