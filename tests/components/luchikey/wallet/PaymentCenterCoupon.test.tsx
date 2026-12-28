import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const account = vi.hoisted(() => ({
  signedIn: true,
  status: { user: { id: 1 } } as { user: { id: number } } | undefined,
  watchRecharge: vi.fn(),
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => () => {},
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => vi.fn(),
}));
// 对话框本身由 TopUpDialog / OrdersDialog 的测试管：这里只看付款中心交给它的参数
vi.mock("@/components/luchikey/wallet/payment/TopUpDialog", () => ({
  TopUpDialog: (props: {
    open: boolean;
    initialCoupon?: UserCoupon | null;
  }) => (
    <p data-testid="fake-topup">
      {`${props.open ? "open" : "closed"}:${props.initialCoupon?.id ?? "none"}`}
    </p>
  ),
}));
vi.mock("@/components/luchikey/wallet/payment/OrdersDialog", () => ({
  OrdersDialog: () => null,
}));

import {
  PaymentCenterProvider,
  usePaymentCenter,
} from "@/components/luchikey/wallet/payment/PaymentCenter";

const COUPON: UserCoupon = {
  id: 41,
  name: "满100减10",
  template: {
    name: "满100减10",
    kind: "fixed",
    currency: "CNY",
    minAmount: 100,
    value: 10,
    maxDiscount: 0,
    stackable: true,
  },
  source: "admin",
  status: "available",
  orderId: null,
  orderStatus: null,
  discountAmount: 0,
  bonusAmount: 0,
  expiresAt: null,
  usedAt: null,
  createdAt: null,
};

function Openers() {
  const { openTopUp, openTopUpWithCoupon } = usePaymentCenter();
  return (
    <>
      <button type="button" onClick={() => openTopUpWithCoupon(COUPON)}>
        with-coupon
      </button>
      <button type="button" onClick={openTopUp}>
        plain
      </button>
    </>
  );
}

const client = createTestQueryClient();
const tree = () => (
  <QueryClientProvider client={client}>
    <PaymentCenterProvider>
      <Openers />
    </PaymentCenterProvider>
  </QueryClientProvider>
);

afterEach(() => {
  account.signedIn = true;
  vi.clearAllMocks();
});

describe("PaymentCenterProvider with a coupon", () => {
  it("opens the top-up with the coupon only when asked to", async () => {
    const user = userEvent.setup();
    const { rerender } = render(tree());
    // 懒挂载：首次打开前不渲染或下载充值对话框
    expect(screen.queryByTestId("fake-topup")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "with-coupon" }));
    const dialog = () => screen.getByTestId("fake-topup");
    expect(await screen.findByTestId("fake-topup")).toHaveTextContent(
      "open:41",
    );

    // 直接当点击回调用的 openTopUp（收到的是点击事件）：不带券
    await user.click(screen.getByRole("button", { name: "plain" }));
    expect(dialog()).toHaveTextContent("open:none");

    await user.click(screen.getByRole("button", { name: "with-coupon" }));
    expect(dialog()).toHaveTextContent("open:41");

    // 退出登录：关掉，券也清掉
    account.signedIn = false;
    rerender(tree());
    expect(dialog()).toHaveTextContent("closed:none");
  });
});
