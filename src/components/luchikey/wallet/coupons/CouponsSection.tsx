import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useTranslation } from "react-i18next";
import { CircleDollarSign, History, TicketPercent } from "lucide-react";
import { FormErrorAlert, PillButton } from "@/components/luchikey/kit";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import { scrollPageToElement } from "../../shell/pageScroll";
import { OrderDetailDialog } from "../payment/OrderDetailDialog";
import { usePaymentCenter } from "../payment/PaymentCenter";
import { useTopUpState } from "../payment/useTopUpState";
import { CouponCard } from "./CouponCard";
import {
  CouponFilterChips,
  ReservedNotice,
  tabStatus,
  type CouponTab,
} from "./CouponFilters";
import { useCouponList } from "./couponQueries";
import {
  subscribeCouponsViewRequest,
  takeCouponsViewRequest,
} from "./couponsIntent";
import { CouponUsageDialog } from "./CouponUsageDialog";
import { useCouponOrderActions } from "./useCouponOrderActions";
import { useReturnFocus, useReturnFocusToOpener } from "./useReturnFocus";

/** 一张券最窄多宽：窄窗口一列，宽了自动两三列 */
const CARD_MIN_WIDTH = 280;
const GRID_STYLE: CSSProperties = {
  gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${CARD_MIN_WIDTH}px), 1fr))`,
};
/** 滚过来时标题上面留的空 */
const SCROLL_MARGIN = 16;

/**
 * 钱包页「我的优惠券」：按状态筛选（默认「可用」）。可用的券卡上有「去使用」（打开充值并预选这张券），
 * 用过的、锁着的有「查看订单」；标题行右边是「使用记录」。
 * 「全部功能」「订单与其他」里的「优惠券」会把页面滚到这一节（见 couponsIntent.ts）。
 */
export function CouponsSection() {
  const { t } = useTranslation();
  const account = useRelayAccount();
  const accountId = account?.status?.user?.id ?? null;
  const prevAccountIdRef = useRef<number | null>(accountId);
  const [tab, setTab] = useState<CouponTab>("available");
  const [orderId, setOrderId] = useState<number | null>(null);
  const [usageOpen, setUsageOpen] = useState(false);

  // Close open order/usage dialogs when switching accounts
  useEffect(() => {
    if (prevAccountIdRef.current === accountId) return;
    prevAccountIdRef.current = accountId;
    setOrderId(null);
    setUsageOpen(false);
  }, [accountId]);
  const usageButton = useReturnFocus(usageOpen);
  // 券卡上的「查看订单」：订单对话框关掉后焦点回到点开它的那个按钮
  const orderOpener = useReturnFocusToOpener();
  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const orderActions = useCouponOrderActions(() => setOrderId(null));

  // 进钱包页时（或已经在钱包页上）有人要看优惠券：滚过来，焦点放到标题上（读屏从这里念）。
  // 只滚钱包页自己的滚动区，不用 scrollIntoView：它会把外壳的白纸也滚上去，页头就不见了
  useEffect(() => {
    const showIfRequested = () => {
      if (!takeCouponsViewRequest()) return;
      setTab("available");
      if (sectionRef.current) {
        scrollPageToElement(sectionRef.current, SCROLL_MARGIN);
      }
      headingRef.current?.focus({ preventScroll: true });
    };
    showIfRequested();
    return subscribeCouponsViewRequest(showIfRequested);
  }, []);

  return (
    <section
      ref={sectionRef}
      aria-labelledby="lk-wallet-coupons"
      data-testid="lk-wallet-coupons"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-[1_1_260px] flex-col">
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
        <PillButton
          ref={usageButton}
          variant="link"
          size="sm"
          icon={History}
          aria-haspopup="dialog"
          onClick={() => setUsageOpen(true)}
        >
          {t("luchikey.coupons.section.usage")}
        </PillButton>
      </div>
      <div className="mt-3">
        <CouponFilterChips value={tab} onChange={setTab} />
      </div>
      <CouponTabPanel
        key={tab}
        tab={tab}
        onViewOrder={(id) => {
          orderOpener.remember();
          setOrderId(id);
        }}
        onShowReserved={() => setTab("reserved")}
      />
      <OrderDetailDialog
        orderId={orderId}
        onCloseAutoFocus={orderOpener.onCloseAutoFocus}
        onOpenChange={(open) => {
          if (!open) setOrderId(null);
        }}
        onResume={orderActions.onResume}
        onOpenOrders={orderActions.onOpenOrders}
      />
      <CouponUsageDialog open={usageOpen} onOpenChange={setUsageOpen} />
    </section>
  );
}

interface TabPanelProps {
  tab: CouponTab;
  onViewOrder: (orderId: number) => void;
  onShowReserved: () => void;
}

function CouponTabPanel({ tab, onViewOrder, onShowReserved }: TabPanelProps) {
  const { t } = useTranslation();
  const topUpOpen = useTopUpState() === "available";
  const list = useCouponList(tabStatus(tab));
  const items = useMemo(() => uniqueCoupons(list.data?.pages), [list.data]);
  const total = list.data?.pages[0]?.total ?? 0;
  const notice = (
    <ReservedNotice enabled={tab === "available"} onView={onShowReserved} />
  );

  if (list.isError && items.length === 0) {
    return (
      <div className="mt-3">
        <LoadFailed
          error={list.error}
          retrying={list.isFetching}
          onRetry={() => void list.refetch()}
        />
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
  if (items.length === 0) {
    return (
      <div className="mt-3 flex flex-col gap-2.5">
        <EmptyCoupons tab={tab} />
        {notice}
      </div>
    );
  }
  return (
    <div className="mt-3 flex flex-col gap-2.5">
      <p className="lk-num m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.coupons.section.total", { count: total || items.length })}
      </p>
      <ul className="m-0 grid list-none gap-2.5 p-0" style={GRID_STYLE}>
        {items.map((coupon) => (
          <li key={coupon.id} className="min-w-0">
            <CouponCard
              coupon={coupon}
              actions={
                cardActionsFor(coupon, topUpOpen) ? (
                  <CardActions
                    coupon={coupon}
                    topUpOpen={topUpOpen}
                    onViewOrder={onViewOrder}
                  />
                ) : undefined
              }
            />
          </li>
        ))}
      </ul>
      {notice}
      {list.isError && (
        <LoadFailed
          error={list.error}
          retrying={list.isFetchingNextPage || list.isFetching}
          onRetry={() =>
            void (list.isFetchNextPageError
              ? list.fetchNextPage()
              : list.refetch())
          }
        />
      )}
      {list.hasNextPage && !list.isError && (
        <PillButton
          variant="link"
          className="self-center"
          loading={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {t("luchikey.coupons.section.more")}
        </PillButton>
      )}
    </div>
  );
}

/**
 * 券卡底部有哪些按钮：可用的「去使用」（充值开着时才有，点进去会预选这张券）；用过的、锁在
 * 待支付订单里的「查看订单」。作废、过期的只有状态标签。都没有时 null（卡上不留空行）。
 */
function cardActionsFor(
  coupon: UserCoupon,
  topUpOpen: boolean,
): { canUse: boolean; orderId: number | null } | null {
  const canUse = coupon.status === "available" && topUpOpen;
  const orderId =
    coupon.status === "used" || coupon.status === "reserved"
      ? coupon.orderId
      : null;
  return canUse || orderId !== null ? { canUse, orderId } : null;
}

function CardActions({
  coupon,
  topUpOpen,
  onViewOrder,
}: {
  coupon: UserCoupon;
  topUpOpen: boolean;
  onViewOrder: (orderId: number) => void;
}) {
  const { t } = useTranslation();
  const { openTopUpWithCoupon } = usePaymentCenter();
  const actions = cardActionsFor(coupon, topUpOpen);
  if (!actions) return null;
  const { canUse, orderId } = actions;
  const name = coupon.name || coupon.template.name;
  return (
    <>
      {canUse && (
        <PillButton
          size="sm"
          variant="soft"
          icon={CircleDollarSign}
          aria-label={t("luchikey.coupons.card.useAria", { name })}
          onClick={() => openTopUpWithCoupon(coupon)}
        >
          {t("luchikey.coupons.card.use")}
        </PillButton>
      )}
      {orderId !== null && (
        <PillButton
          size="sm"
          variant="link"
          aria-label={t("luchikey.coupons.card.viewOrderAria", {
            order: orderId,
          })}
          aria-haspopup="dialog"
          onClick={() => onViewOrder(orderId)}
        >
          {t("luchikey.coupons.card.viewOrder")}
        </PillButton>
      )}
    </>
  );
}

function LoadFailed({
  error,
  retrying,
  onRetry,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <FormErrorAlert>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          {t("luchikey.coupons.section.loadFailed", {
            error: relayErrorMessage(t, error),
          })}
        </span>
        <PillButton
          size="sm"
          variant="outline"
          loading={retrying}
          onClick={onRetry}
        >
          {t("common.retry")}
        </PillButton>
      </div>
    </FormErrorAlert>
  );
}

function EmptyCoupons({ tab }: { tab: CouponTab }) {
  const { t } = useTranslation();
  return (
    <div className="lk-panel flex flex-col items-center gap-1.5 px-4 py-5 text-center">
      <TicketPercent
        aria-hidden="true"
        className="lk-icon h-6 w-6 text-[var(--lk-ink-3)]"
      />
      <p className="m-0 text-[13.5px] font-bold text-[var(--lk-ink-2)]">
        {t(`luchikey.coupons.section.empty.${tab}`)}
      </p>
      {(tab === "available" || tab === "all") && (
        <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.coupons.section.emptyHint")}
        </p>
      )}
    </div>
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
