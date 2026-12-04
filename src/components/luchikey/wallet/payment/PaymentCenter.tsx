import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import type { CreatedOrder } from "@/lib/api/relayPayment";
import { useOpenRelayConsole } from "../../useOpenRelayConsole";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import { OrdersDialog } from "./OrdersDialog";
import { TopUpDialog } from "./TopUpDialog";

interface PaymentCenter {
  /** 打开充值对话框（常直接当点击回调用：不要加参数） */
  openTopUp: () => void;
  /** 打开充值对话框并预选这张券（券卡上的「去使用」） */
  openTopUpWithCoupon: (coupon: UserCoupon) => void;
  /** 用已有待支付订单（例如订阅购买）继续支付 */
  resumeOrder?: (order: CreatedOrder) => void;
  /** 打开「我的订单」 */
  openOrders: () => void;
}

const PaymentCenterContext = createContext<PaymentCenter | null>(null);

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
 */
export function PaymentCenterProvider({ children }: { children: ReactNode }) {
  const { signedIn, status } = useRelayAccount();
  const userId = status?.user?.id ?? null;
  const lastUserIdRef = useRef<number | null>(userId);
  // 每次打开都换一个 session：对话框整个重新挂载，不会先闪出上一单（再开一次付款页、再提示一次到账）
  const [topUp, setTopUp] = useState<TopUpState>(CLOSED_TOP_UP);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const startTopUp = (
    resume: CreatedOrder | null,
    coupon: UserCoupon | null = null,
  ) =>
    setTopUp((current) => ({
      open: true,
      resume,
      coupon,
      session: current.session + 1,
    }));
  const value = useMemo<PaymentCenter>(
    () => ({
      openTopUp: () => startTopUp(null),
      openTopUpWithCoupon: (coupon) => startTopUp(null, coupon),
      resumeOrder: (order) => startTopUp(order),
      openOrders: () => setOrdersOpen(true),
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
  return (
    <PaymentCenterContext.Provider value={value}>
      {children}
      <TopUpDialog
        key={`${userId ?? "guest"}:${topUp.session}`}
        open={topUp.open && signedIn}
        resume={topUp.resume}
        initialCoupon={topUp.coupon}
        onOpenChange={(open) => setTopUp((current) => ({ ...current, open }))}
        onOpenOrders={() => {
          setTopUp((current) => ({ ...current, open: false }));
          setOrdersOpen(true);
        }}
      />
      <OrdersDialog
        key={userId ?? "guest"}
        open={ordersOpen && signedIn}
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
    </PaymentCenterContext.Provider>
  );
}

/**
 * 充值、订单的入口。外面没有 `PaymentCenterProvider` 时（单独渲染的测试）退回网页控制台。
 */
export function usePaymentCenter(): PaymentCenter {
  const center = useContext(PaymentCenterContext);
  const openConsole = useOpenRelayConsole();
  const { watchRecharge } = useRelayAccount();
  return (
    center ?? {
      openTopUp: () => {
        watchRecharge();
        void openConsole("purchase");
      },
      openTopUpWithCoupon: () => {
        watchRecharge();
        void openConsole("purchase");
      },
      openOrders: () => void openConsole("orders"),
    }
  );
}
