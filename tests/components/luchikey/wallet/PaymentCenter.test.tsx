import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const account = vi.hoisted(() => ({
  signedIn: true,
  watchRecharge: vi.fn(),
  stopRechargeWatch: vi.fn(),
  reportError: vi.fn(),
}));
const paymentApi = vi.hoisted(() => ({
  myOrders: vi.fn(),
  refundProviders: vi.fn(),
  checkoutInfo: vi.fn(),
  config: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
// 订单里的「开工单」按钮要公开设置：这里不测它（OrdersDialog.test.tsx 测）
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ enabled: false, openTickets: vi.fn() }),
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => vi.fn(),
}));
vi.mock("@/lib/api/relayPayment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPayment")>()),
  paymentApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));

import {
  PaymentCenterProvider,
  usePaymentCenter,
} from "@/components/luchikey/wallet/payment/PaymentCenter";

function Openers() {
  const { openOrders } = usePaymentCenter();
  return (
    <button type="button" onClick={openOrders}>
      open-orders
    </button>
  );
}

const tree = (client: ReturnType<typeof createTestQueryClient>) => (
  <QueryClientProvider client={client}>
    <PaymentCenterProvider>
      <Openers />
    </PaymentCenterProvider>
  </QueryClientProvider>
);

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  account.signedIn = true;
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  usageApi.publicSettings.mockReset().mockResolvedValue({
    errorRequestsVisible: false,
    paymentBalanceDisabled: false,
  });
  paymentApi.myOrders.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    pages: 0,
  });
  paymentApi.refundProviders.mockReset().mockResolvedValue([]);
});

describe("PaymentCenterProvider", () => {
  it("closes its dialogs when the account signs out", async () => {
    const user = userEvent.setup();
    const client = createTestQueryClient();
    const { rerender } = render(tree(client));
    await user.click(screen.getByRole("button", { name: "open-orders" }));
    expect(
      await screen.findByRole("dialog", { name: "我的订单" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("还没有订单")).toBeInTheDocument();

    // 退出 / 登录失效：不留在登录页上面
    account.signedIn = false;
    rerender(tree(client));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "我的订单" }),
      ).not.toBeInTheDocument(),
    );
  });
});
