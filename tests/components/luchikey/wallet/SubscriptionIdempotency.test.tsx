import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { SubscriptionCheckoutDialog } from "@/components/luchikey/wallet/subscriptions/SubscriptionCheckoutDialog";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => {
  const account = {
    signedIn: true,
    loading: false,
    status: { user: { id: 1, email: "vip@example.com" } },
    openLogin: vi.fn(),
    reportError: vi.fn(),
    watchRecharge: vi.fn(),
    stopRechargeWatch: vi.fn(),
  };
  return {
    useRelayAccount: () => account,
    useOptionalRelayAccount: () => account,
  };
});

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

/** 登录着：对话框看订阅开没开，一直用着网关的公开设置 */
const SIGNED_IN = {
  signedIn: true,
  remembered: true,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
  user: { id: 1, email: "vip@example.com", username: "" },
};

/** 本机读到的网关设置：订阅、在线支付、余额直充都开着 */
const SETTINGS = {
  subscription_enabled: true,
  payment_enabled: true,
  payment_balance_disabled: false,
};

/** 网关关了整个在线支付：订阅单也会被拒 */
const PAYMENT_OFF = { ...SETTINGS, payment_enabled: false };

/** 只关了余额直充：网关照常接订阅单 */
const BALANCE_OFF = { ...SETTINGS, payment_balance_disabled: true };

/** 调某个网关接口的每一次 */
function callsTo(endpoint: string) {
  return mockInvoke.mock.calls.filter(
    ([cmd, payload]) =>
      cmd === "relay_call" &&
      (payload as { endpoint?: string }).endpoint === endpoint,
  );
}

/** 每次下单带的幂等键 */
function orderKeys(): string[] {
  return callsTo("payment.createOrder").map(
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
  const onOrderCreated = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <SubscriptionCheckoutDialog
        open
        onOpenChange={vi.fn()}
        onOrderCreated={onOrderCreated}
      />
    </QueryClientProvider>,
  );
  return { onOrderCreated, client };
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

describe("SubscriptionCheckoutDialog payment switches", () => {
  /** 网关每次回的公开设置（默认都开着） */
  let publicSettings: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    publicSettings = vi.fn().mockReturnValue(SETTINGS);
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_account_status") return SIGNED_IN;
        if (cmd !== "relay_call") return null;
        if (args?.endpoint === "settings.public") return publicSettings();
        if (args?.endpoint === "payment.checkoutInfo") return CHECKOUT;
        if (args?.endpoint === "subscriptions.list") return [];
        if (args?.endpoint === "payment.createOrder") return createOrder();
        return null;
      },
    );
  });

  /** 对话框开着时网关改了开关：换掉网关回的设置，再读一次 */
  async function readSettingsAgain(
    client: QueryClient,
    settings: typeof SETTINGS,
  ) {
    publicSettings.mockReturnValue(settings);
    await act(() =>
      client.invalidateQueries({ queryKey: relayQueryKeys.publicSettings }),
    );
  }

  it("reads the payment switches again when the gateway says online payment is off", async () => {
    // 本机读到的设置还说开着，下单时网关才说关了
    createOrder.mockRejectedValue({
      kind: "forbidden",
      reason: "PAYMENT_DISABLED",
      status: 403,
      message: "payment is disabled",
    });
    renderDialog();
    const pay = await payButton();
    // 打开对话框时各读了一次
    await waitFor(() => expect(callsTo("settings.public")).toHaveLength(1));
    expect(callsTo("payment.checkoutInfo")).toHaveLength(1);

    fireEvent.click(pay);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "在线支付暂时关闭了，可以改用兑换码",
    );
    // 被拒之后重新读设置和结账信息：各处「续费」「开通订阅」「充值」按新的开关显示
    await waitFor(() => {
      expect(callsTo("settings.public")).toHaveLength(2);
      expect(callsTo("payment.checkoutInfo")).toHaveLength(2);
    });
  });

  it("locks the pay button once the re-read settings say online payment is off", async () => {
    // 打开时读到的设置还说开着；网关拒单后再读，说关了
    publicSettings.mockReturnValueOnce(SETTINGS).mockReturnValue(PAYMENT_OFF);
    createOrder.mockRejectedValue({
      kind: "forbidden",
      reason: "PAYMENT_DISABLED",
      status: 403,
      message: "payment is disabled",
    });
    renderDialog();
    const pay = await payButton();
    await waitFor(() => expect(callsTo("settings.public")).toHaveLength(1));

    fireEvent.click(pay);
    await waitFor(() => expect(callsTo("settings.public")).toHaveLength(2));
    // 锁住它的是新读到的开关，不是下单中的转圈
    await waitFor(() => {
      expect(pay).toBeDisabled();
      expect(pay).not.toHaveAttribute("aria-busy");
    });
    // 原因只说一遍
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent("在线支付暂时关闭了，可以改用兑换码");

    // 再点也不会再下一单
    fireEvent.click(pay);
    expect(callsTo("payment.createOrder")).toHaveLength(1);
  });

  it("clears the refusal and takes the order once online payment is back on", async () => {
    // 打开时开着；网关拒单后再读，说关了
    publicSettings.mockReturnValueOnce(SETTINGS).mockReturnValue(PAYMENT_OFF);
    createOrder
      .mockRejectedValueOnce({
        kind: "forbidden",
        reason: "PAYMENT_DISABLED",
        status: 403,
        message: "payment is disabled",
      })
      .mockResolvedValueOnce(CREATED);
    const { client, onOrderCreated } = renderDialog();
    const pay = await payButton();
    await waitFor(() => expect(callsTo("settings.public")).toHaveLength(1));

    fireEvent.click(pay);
    await waitFor(() => expect(callsTo("settings.public")).toHaveLength(2));
    await waitFor(() => {
      expect(pay).toBeDisabled();
      expect(pay).not.toHaveAttribute("aria-busy");
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "在线支付暂时关闭了，可以改用兑换码",
    );

    // 对话框还开着，网关又开了在线支付
    await readSettingsAgain(client, SETTINGS);
    // 「关了」那条原因过时了：不再和能点的「去支付」一起出现
    await waitFor(() => {
      expect(pay).toBeEnabled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    fireEvent.click(pay);
    await waitFor(() => expect(onOrderCreated).toHaveBeenCalledTimes(1));
    expect(callsTo("payment.createOrder")).toHaveLength(2);
  });

  it("keeps the pay button locked when online payment is already off", async () => {
    publicSettings.mockReturnValue(PAYMENT_OFF);
    renderDialog();
    const pay = await payButton();
    await waitFor(() => expect(pay).toBeDisabled());
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent("在线支付暂时关闭了，可以改用兑换码");

    fireEvent.click(pay);
    expect(callsTo("payment.createOrder")).toHaveLength(0);
  });

  it("still takes plan orders when only balance top-ups are off", async () => {
    publicSettings.mockReturnValue(BALANCE_OFF);
    createOrder.mockResolvedValue(CREATED);
    const { onOrderCreated } = renderDialog();
    const pay = await payButton();
    // 对话框读到设置之后才去取订阅列表：这时按钮已经按读到的开关显示
    await waitFor(() => expect(callsTo("subscriptions.list")).toHaveLength(1));
    expect(pay).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(pay);
    await waitFor(() => expect(onOrderCreated).toHaveBeenCalledTimes(1));
    expect(callsTo("payment.createOrder")).toHaveLength(1);
  });

  it("keeps the payment switches after a network error", async () => {
    createOrder.mockRejectedValue({ kind: "network", message: "offline" });
    renderDialog();
    const pay = await payButton();
    await waitFor(() => expect(callsTo("settings.public")).toHaveLength(1));

    fireEvent.click(pay);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "连不上 LuchiKey，请检查网络或代理设置",
    );
    // 断网和支付开关无关：不重新读
    expect(callsTo("settings.public")).toHaveLength(1);
    expect(callsTo("payment.checkoutInfo")).toHaveLength(1);
  });

  it("shows a network error again after online payment was off and back on", async () => {
    createOrder.mockRejectedValue({ kind: "network", message: "offline" });
    const { client } = renderDialog();
    const pay = await payButton();
    await waitFor(() => expect(callsTo("settings.public")).toHaveLength(1));

    fireEvent.click(pay);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "连不上 LuchiKey，请检查网络或代理设置",
    );

    // 网关关了在线支付：只说关了，断网那条先不提
    await readSettingsAgain(client, PAYMENT_OFF);
    await waitFor(() => expect(pay).toBeDisabled());
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent("在线支付暂时关闭了，可以改用兑换码");
    expect(alerts[0]).not.toHaveTextContent("连不上 LuchiKey");

    // 又开了：断网和开关无关，那条原因还在
    await readSettingsAgain(client, SETTINGS);
    await waitFor(() => expect(pay).toBeEnabled());
    expect(screen.getByRole("alert")).toHaveTextContent(
      "连不上 LuchiKey，请检查网络或代理设置",
    );
  });

  it("blocks submit when plan total violates method singleMin/singleMax (W-P2-2)", async () => {
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_account_status") return SIGNED_IN;
        if (cmd !== "relay_call") return null;
        if (args?.endpoint === "settings.public") return SETTINGS;
        if (args?.endpoint === "payment.checkoutInfo") {
          return {
            ...CHECKOUT,
            methods: {
              alipay: {
                payment_type: "alipay",
                display_name: "支付宝",
                single_min: 10,
                single_max: 50,
              },
            },
          };
        }
        if (args?.endpoint === "subscriptions.list") return [];
        if (args?.endpoint === "payment.createOrder") return createOrder();
        return null;
      },
    );

    renderDialog();
    const pay = await payButton();
    await waitFor(() => expect(pay).toBeDisabled());
    expect(screen.getByRole("alert")).toHaveTextContent(/50/);
    fireEvent.click(pay);
    expect(callsTo("payment.createOrder")).toHaveLength(0);
  });
});
