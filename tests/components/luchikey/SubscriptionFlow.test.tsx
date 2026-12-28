import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});
import { SubscriptionCheckoutDialog } from "@/components/luchikey/wallet/subscriptions/SubscriptionCheckoutDialog";
import { WalletPage } from "@/components/luchikey/wallet/WalletPage";

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => {
  const account = {
    signedIn: true,
    loading: false,
    status: { user: { email: "vip@example.com" } },
    openLogin: vi.fn(),
    reportError: vi.fn(),
    watchRecharge: vi.fn(),
    stopRechargeWatch: vi.fn(),
  };
  return {
    useRelayAccount: () => account,
    useOptionalRelayAccount: () => account,
    useRelayAccountActions: () => account,
    useRelayErrorReporter: () => account.reportError,
  };
});

describe("WalletPage subscriptions and platform quotas", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_dashboard") {
          return {
            balance: 25,
            availableBalance: 25,
            activeTemporaryBalance: 0,
            temporaryBalanceExpiresAt: null,
          };
        }
        if (cmd === "relay_account_status") {
          return {
            signedIn: true,
            remembered: true,
            twoFactorPending: false,
            host: "sub2api.luchikey.com",
            user: { id: 1, email: "user@example.com", username: "" },
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "settings.public") {
          return {
            subscription_enabled: true,
            payment_enabled: true,
            payment_balance_disabled: false,
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "subscriptions.list") {
          return [
            {
              id: 7,
              group_id: 5,
              status: "active",
              expires_at: "2026-12-20T00:00:00Z",
              daily_usage_usd: 4,
              daily_window_start: "2026-11-26T00:00:00Z",
              group: {
                id: 5,
                name: "Claude Pro Sub",
                platform: "anthropic",
                daily_limit_usd: 10,
              },
            },
          ];
        }
        if (cmd === "relay_call" && args?.endpoint === "user.platformQuotas") {
          return {
            platform_quotas: [
              {
                platform: "openai",
                daily_usage_usd: 3,
                daily_limit_usd: 10,
              },
            ],
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "payment.checkoutInfo") {
          return {
            methods: {
              alipay: { payment_type: "alipay", display_name: "支付宝" },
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
        }
        if (cmd === "relay_call" && args?.endpoint === "redeem.history") {
          return { items: [], total: 0, page: 1, page_size: 20 };
        }
        if (cmd === "relay_call" && args?.endpoint === "tickets.summary") {
          return { unread_count: 0 };
        }
        return null;
      },
    );
  });

  it("renders subscriptions, platform quotas, and opens checkout dialog", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <WalletPage onOpenUsage={vi.fn()} onOpenPrices={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("lk-subscription-7")).toBeInTheDocument();
    });
    expect(screen.getAllByText(/Claude Pro Sub/).length).toBeGreaterThanOrEqual(
      1,
    );
    expect(screen.getByTestId("lk-platform-quotas")).toBeInTheDocument();
    expect(screen.getByText(/openai/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /开通订阅|Subscribe/ }));
    await waitFor(() => {
      expect(screen.getByText("月卡 Plus")).toBeInTheDocument();
    });
  });

  it("resets selected plan when initialGroupId switches to another subscription group", async () => {
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_account_status") {
          return {
            signedIn: true,
            remembered: true,
            twoFactorPending: false,
            host: "sub2api.luchikey.com",
            user: { id: 1, email: "vip@example.com", username: "" },
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "payment.checkoutInfo") {
          return {
            methods: {
              alipay: { payment_type: "alipay", display_name: "支付宝" },
            },
            plans: [
              {
                id: 11,
                group_id: 5,
                group_name: "Claude Pro Sub",
                group_platform: "anthropic",
                product_name: "Claude 月卡",
                name: "Claude 月卡",
                price: 99,
                validity_days: 30,
                validity_unit: "day",
              },
              {
                id: 22,
                group_id: 8,
                group_name: "Codex Sub",
                group_platform: "openai",
                product_name: "Codex 月卡",
                name: "Codex 月卡",
                price: 129,
                validity_days: 30,
                validity_unit: "day",
              },
              {
                id: 33,
                group_id: 9,
                group_name: "Gemini Sub",
                group_platform: "gemini",
                product_name: "Gemini 月卡",
                name: "Gemini 月卡",
                price: 159,
                validity_days: 30,
                validity_unit: "day",
              },
            ],
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "subscription.list") {
          return [];
        }
        return null;
      },
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <SubscriptionCheckoutDialog
          open
          initialGroupId={5}
          onOpenChange={vi.fn()}
          onOrderCreated={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /^去支付 ¥99\.00$/ }),
      ).toBeInTheDocument();
    });

    // 用户手动切换到第二份套餐，随后 initialGroupId 切到 9 组时应清空原选择并切换到新组套餐
    fireEvent.click(screen.getByText("Codex 月卡"));
    expect(
      screen.getByRole("button", { name: /^去支付 ¥129\.00$/ }),
    ).toBeInTheDocument();

    rerender(
      <QueryClientProvider client={client}>
        <SubscriptionCheckoutDialog
          open
          initialGroupId={9}
          onOpenChange={vi.fn()}
          onOrderCreated={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /^去支付 ¥159\.00$/ }),
      ).toBeInTheDocument();
    });
  });

  it("shows USD-to-CNY conversion and channel fee preview on SubscriptionCheckoutDialog", async () => {
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_call" && args?.endpoint === "payment.checkoutInfo") {
          return {
            subscription_usd_to_cny_rate: 7.2,
            methods: {
              alipay: {
                payment_type: "alipay",
                display_name: "支付宝",
                currency: "CNY",
                fee_rate: 2,
              },
            },
            plans: [
              {
                id: 41,
                group_id: 5,
                group_name: "Claude Pro Sub",
                group_platform: "anthropic",
                product_name: "Claude Dollar Plan",
                name: "Claude Dollar Plan",
                price: 10,
                currency: "USD",
                validity_days: 30,
                validity_unit: "day",
              },
            ],
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "subscriptions.list") {
          return [];
        }
        return null;
      },
    );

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

    await waitFor(() => {
      expect(screen.getByText(/1 USD = 7\.2 CNY/)).toBeInTheDocument();
    });
    expect(screen.getByText("¥1.44")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^去支付 ¥73\.44$/ }),
    ).toBeInTheDocument();
  });
});
