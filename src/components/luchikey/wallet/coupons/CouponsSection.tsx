import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useTranslation } from "react-i18next";
import { CircleDollarSign, TicketPercent } from "lucide-react";
import {
  FormErrorAlert,
  PillButton,
  SegmentedSwitch,
  type SegmentedOption,
} from "@/components/luchikey/kit";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { usePaymentCenter } from "../payment/PaymentCenter";
import { useTopUpState } from "../payment/useTopUpState";
import { CouponCard } from "./CouponCard";
import { useCouponList } from "./couponQueries";
import {
  subscribeCouponsViewRequest,
  takeCouponsViewRequest,
} from "./couponsIntent";

/** 三个标签：可用 / 已使用 / 已过期（就是网关的状态名） */
const TABS = ["available", "used", "expired"] as const;
type CouponTab = (typeof TABS)[number];

/** 一张券最窄多宽：窄窗口一列，宽了自动两三列 */
const CARD_MIN_WIDTH = 280;
const GRID_STYLE: CSSProperties = {
  gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${CARD_MIN_WIDTH}px), 1fr))`,
};

/**
 * 钱包页「我的优惠券」：按状态分三个标签看券；可用的下面有「去充值」（选券在充值对话框里）。
 * 「全部功能」「订单与其他」里的「优惠券」会把页面滚到这一节（见 couponsIntent.ts）。
 */
export function CouponsSection() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<CouponTab>("available");
  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // 进钱包页时（或已经在钱包页上）有人要看优惠券：滚过来，焦点放到标题上（读屏从这里念）
  useEffect(() => {
    const showIfRequested = () => {
      if (!takeCouponsViewRequest()) return;
      setTab("available");
      sectionRef.current?.scrollIntoView?.({ block: "start" });
      headingRef.current?.focus({ preventScroll: true });
    };
    showIfRequested();
    return subscribeCouponsViewRequest(showIfRequested);
  }, []);

  const options: SegmentedOption<CouponTab>[] = TABS.map((value) => ({
    value,
    label: t(`luchikey.coupons.tabs.${value}`),
  }));

  return (
    <section
      ref={sectionRef}
      aria-labelledby="lk-wallet-coupons"
      data-testid="lk-wallet-coupons"
      className="scroll-mt-4"
    >
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col">
          <h2
            id="lk-wallet-coupons"
            ref={headingRef}
            tabIndex={-1}
            className="m-0 text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)] focus:outline-none"
          >
            {t("luchikey.coupons.section.title")}
          </h2>
          <p className="m-0 mt-0.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
            {t("luchikey.coupons.section.subtitle")}
          </p>
        </div>
        <SegmentedSwitch
          options={options}
          value={tab}
          onChange={setTab}
          ariaLabel={t("luchikey.coupons.section.tabs")}
        />
      </div>
      <CouponTabPanel key={tab} tab={tab} />
    </section>
  );
}

function CouponTabPanel({ tab }: { tab: CouponTab }) {
  const { t } = useTranslation();
  const list = useCouponList(tab);
  const items = useMemo(() => uniqueCoupons(list.data?.pages), [list.data]);
  const total = list.data?.pages[0]?.total ?? 0;

  if (list.isError && items.length === 0) {
    return (
      <div className="mt-3">
        <FormErrorAlert>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {t("luchikey.coupons.section.loadFailed", {
                error: relayErrorMessage(t, list.error),
              })}
            </span>
            <PillButton
              size="sm"
              variant="outline"
              loading={list.isFetching}
              onClick={() => void list.refetch()}
            >
              {t("common.retry")}
            </PillButton>
          </div>
        </FormErrorAlert>
      </div>
    );
  }
  if (list.isLoading) {
    return (
      <div aria-hidden="true" className="mt-3 grid gap-2.5" style={GRID_STYLE}>
        {[0, 1].map((index) => (
          <div
            key={index}
            className="h-[88px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
          />
        ))}
      </div>
    );
  }
  if (items.length === 0) return <EmptyCoupons tab={tab} />;
  return (
    <div className="mt-3 flex flex-col gap-2.5">
      <p className="lk-num m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.coupons.section.total", { count: total || items.length })}
      </p>
      <ul className="m-0 grid list-none gap-2.5 p-0" style={GRID_STYLE}>
        {items.map((coupon) => (
          <li key={coupon.id} className="min-w-0">
            <CouponCard coupon={coupon} />
          </li>
        ))}
      </ul>
      {list.isError && (
        <FormErrorAlert>
          {t("luchikey.coupons.section.loadFailed", {
            error: relayErrorMessage(t, list.error),
          })}
        </FormErrorAlert>
      )}
      {list.hasNextPage && (
        <PillButton
          variant="link"
          className="self-center"
          loading={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {t("luchikey.coupons.section.more")}
        </PillButton>
      )}
      {tab === "available" && <TopUpButton />}
    </div>
  );
}

function EmptyCoupons({ tab }: { tab: CouponTab }) {
  const { t } = useTranslation();
  return (
    <div className="lk-panel mt-3 flex flex-col items-center gap-1.5 px-4 py-5 text-center">
      <TicketPercent
        aria-hidden="true"
        className="lk-icon h-6 w-6 text-[var(--lk-ink-3)]"
      />
      <p className="m-0 text-[13.5px] font-bold text-[var(--lk-ink-2)]">
        {t(`luchikey.coupons.section.empty.${tab}`)}
      </p>
      {tab === "available" && (
        <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.coupons.section.emptyHint")}
        </p>
      )}
    </div>
  );
}

/** 可用的券在充值对话框里选：直接开充值（充值关了就不放，点进去也用不了） */
function TopUpButton() {
  const { t } = useTranslation();
  const { openTopUp } = usePaymentCenter();
  if (useTopUpState() !== "available") return null;
  return (
    <PillButton
      variant="soft"
      icon={CircleDollarSign}
      className="self-start"
      onClick={openTopUp}
    >
      {t("luchikey.coupons.section.use")}
    </PillButton>
  );
}

/** 翻页时网关的列表会动（新发了券）：按 id 去重，保持先来的顺序 */
function uniqueCoupons(
  pages: ReadonlyArray<{ items: UserCoupon[] }> | undefined,
): UserCoupon[] {
  const seen = new Set<number>();
  return (pages ?? [])
    .flatMap((page) => page.items)
    .filter((coupon) => {
      if (seen.has(coupon.id)) return false;
      seen.add(coupon.id);
      return true;
    });
}
