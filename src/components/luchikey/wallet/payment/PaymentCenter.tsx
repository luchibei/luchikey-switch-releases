import {
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import type { CreatedOrder } from "@/lib/api/relayPayment";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  PaymentCenterContext,
  usePaymentCenter,
  type PaymentCenter,
} from "./PaymentCenterContext";

export { usePaymentCenter };

const TopUpDialog = lazy(() =>
  import("./TopUpDialog").then((m) => ({ default: m.TopUpDialog })),
);
const OrdersDialog = lazy(() =>
  import("./OrdersDialog").then((m) => ({ default: m.OrdersDialog })),
);

/** 充值对话框：开没开、接着付哪一单、预选哪张券；每次打开换一个 session */
interface TopUpState {
  open: boolean;
  resume: CreatedOrder | null;
  coupon: UserCoupon | null;
  session: number;
}

const CLOSED_TOP_UP: TopUpState = {
  open: false,
  resume: null,
  coupon: null,
  session: 0,
};

/**
 * 充值和订单对话框只放一份，钱包栏的快捷操作、钱包页、订单之间都开同一个。
 * 挂在 `RelayAccountProvider` 里面（main.tsx）。
 * 对话框正文按首次打开懒加载（sticky everOpened 保留 Radix 关闭退场动画）。
 */
export function PaymentCenterProvider({ children }: { children: ReactNode }) {
  const { signedIn, status } = useRelayAccount();
  const userId = status?.user?.id ?? null;
  const lastUserIdRef = useRef<number | null>(userId);
  // 每次打开都换一个 session：对话框整个重新挂载，不会先闪出上一单（再开一次付款页、再提示一次到账）
  const [topUp, setTopUp] = useState<TopUpState>(CLOSED_TOP_UP);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [topUpEverOpened, setTopUpEverOpened] = useState(false);
  const [ordersEverOpened, setOrdersEverOpened] = useState(false);

  const startTopUp = (
    resume: CreatedOrder | null,
    coupon: UserCoupon | null = null,
  ) => {
    setTopUpEverOpened(true);
    setTopUp((current) => ({
      open: true,
      resume,
      coupon,
      session: current.session + 1,
    }));
  };
  const openOrders = () => {
    setOrdersEverOpened(true);
    setOrdersOpen(true);
  };
  const value = useMemo<PaymentCenter>(
    () => ({
      openTopUp: () => startTopUp(null),
      openTopUpWithCoupon: (coupon) => startTopUp(null, coupon),
      resumeOrder: (order) => startTopUp(order),
      openOrders,
    }),
    [],
  );
  // 退出、登录失效或切换账号：对话框都关掉并重置 resume（不留在登录页上面，也不拿新账号去查上一个账号的订单）
  useEffect(() => {
    const userChanged = lastUserIdRef.current !== userId;
    lastUserIdRef.current = userId;
    if (signedIn && !userChanged) return;
    setTopUp((current) => ({
      ...CLOSED_TOP_UP,
      session: current.session + 1,
    }));
    setOrdersOpen(false);
  }, [signedIn, userId]);

  const topUpOpen = topUp.open && signedIn;
  const effectiveOrdersOpen = ordersOpen && signedIn;

  return (
    <PaymentCenterContext.Provider value={value}>
      {children}
      {(topUpOpen || topUpEverOpened) && (
        <Suspense fallback={null}>
          <TopUpDialog
            key={`${userId ?? "guest"}:${topUp.session}`}
            open={topUpOpen}
            resume={topUp.resume}
            initialCoupon={topUp.coupon}
            onOpenChange={(open) =>
              setTopUp((current) => ({ ...current, open }))
            }
            onOpenOrders={() => {
              setTopUp((current) => ({ ...current, open: false }));
              openOrders();
            }}
          />
        </Suspense>
      )}
      {(effectiveOrdersOpen || ordersEverOpened) && (
        <Suspense fallback={null}>
          <OrdersDialog
            key={userId ?? "guest"}
            open={effectiveOrdersOpen}
            onOpenChange={setOrdersOpen}
            onResume={(order) => {
              setOrdersOpen(false);
              startTopUp(order);
            }}
            onTopUp={() => {
              setOrdersOpen(false);
              startTopUp(null);
            }}
          />
        </Suspense>
      )}
    </PaymentCenterContext.Provider>
  );
}
