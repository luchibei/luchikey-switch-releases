import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { SubscriptionCheckoutDialog } from "@/components/luchikey/wallet/subscriptions/SubscriptionCheckoutDialog";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    loading: false,
    status: { user: { id: 1, email: "vip@example.com" } },
    openLogin: vi.fn(),
    reportError: vi.fn(),
    watchRecharge: vi.fn(),
    stopRechargeWatch: vi.fn(),
  }),
}));

const CHECKOUT = {
  methods: {
    alipay: { payment_type: "alipay", display_name: "支付宝" },
    wxpay: { payment_type: "wxpay", display_name: "微信支付" },
  },
  plans: [
    {
      id: 11,
      group_id: 5,
      group_name: "Claude Pro Sub",
      group_platform: "anthropic",
      product_name: "月卡 Plus",
      name: "月卡 Plus",
      price: 99,
      validity_days: 1,
      validity_unit: "month",
    },
  ],
};

const CREATED = {
  order_id: 9,
  out_trade_no: "LK9",
  amount: 99,
  pay_amount: 99,
  fee_rate: 0,
  bonus_amount: 0,
  status: "PENDING",
  payment_type: "alipay",
  order_type: "subscription",
  qr_code: "weixin://pay/9",
};

/** 每次下单带的幂等键 */
function orderKeys(): string[] {
  return mockInvoke.mock.calls
    .filter(
      ([cmd, payload]) =>
        cmd === "relay_call" &&
        (payload as { endpoint?: string }).endpoint === "payment.createOrder",
    )
    .map(
      ([, payload]) =>
        (payload as { args: { idempotencyKey: string } }).args.idempotencyKey,
    );
}

let createOrder: ReturnType<typeof vi.fn>;

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  mockInvoke.mockReset();
  createOrder = vi.fn();
  mockInvoke.mockImplementation(
    async (cmd: string, args?: { endpoint?: string }) => {
      if (cmd !== "relay_call") return null;
      if (args?.endpoint === "payment.checkoutInfo") return CHECKOUT;
      if (args?.endpoint === "subscriptions.list") return [];
      if (args?.endpoint === "payment.createOrder") return createOrder();
      return null;
    },
  );
});

function renderDialog() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <SubscriptionCheckoutDialog
        open
        onOpenChange={vi.fn()}
        onOrderCreated={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

async function payButton() {
  return screen.findByRole("button", { name: /^去支付/ });
}

describe("SubscriptionCheckoutDialog idempotency", () => {
  it("retries a lost order with the same key", async () => {
    createOrder
      .mockRejectedValueOnce({ kind: "network", message: "offline" })
      .mockResolvedValueOnce(CREATED);
    renderDialog();
    fireEvent.click(await payButton());
    await waitFor(() => expect(orderKeys()).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    fireEvent.click(await payButton());
    await waitFor(() => expect(orderKeys()).toHaveLength(2));
    const [first, second] = orderKeys();
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).toBe(first);
  });

  it("uses a new key after the gateway refused the order", async () => {
    createOrder
      .mockRejectedValueOnce({
        kind: "invalidRequest",
        status: 400,
        reason: "PLAN_NOT_AVAILABLE",
        message: "plan not available",
      })
      .mockResolvedValueOnce(CREATED);
    renderDialog();
    fireEvent.click(await payButton());
    await waitFor(() => expect(orderKeys()).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    fireEvent.click(await payButton());
    await waitFor(() => expect(orderKeys()).toHaveLength(2));
    const [first, second] = orderKeys();
    expect(second).not.toBe(first);
  });
});
