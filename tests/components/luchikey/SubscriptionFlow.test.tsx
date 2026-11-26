import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});
import { WalletPage } from "@/components/luchikey/wallet/WalletPage";

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    loading: false,
    status: { user: { email: "vip@example.com" } },
    openLogin: vi.fn(),
    reportError: vi.fn(),
    watchRecharge: vi.fn(),
    stopRechargeWatch: vi.fn(),
  }),
}));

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
});
