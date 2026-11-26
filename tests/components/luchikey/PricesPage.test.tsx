import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});
import { PricesPage } from "@/components/luchikey/prices/PricesPage";

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
}));

describe("PricesPage", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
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
            model_plaza_enabled: true,
            server_timezone: "Asia/Shanghai",
            server_utc_offset: "+08:00",
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "pricing.list") {
          return {
            description: "",
            usd_to_cny_rate: 7.2,
            usd_to_cny_rate_defaulted: false,
            currency: {
              wallet_currency: "USD",
              wallet_unit_value: 1,
              customer_currency: "CNY",
              official_currency: "USD",
            },
            groups: [
              {
                id: 5,
                name: "Claude 特价",
                description: "支持提示词缓存",
                platform: "anthropic",
                subscription_type: "standard",
                rate_multiplier: 1,
                user_rate_multiplier: 0.8,
                models: [
                  {
                    name: "claude-sonnet-4",
                    platform: "anthropic",
                    pricing: {
                      billing_mode: "token",
                      input_price: 0.000003,
                      output_price: 0.000015,
                    },
                  },
                ],
              },
            ],
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "groups.rates") {
          return { "5": 0.8 };
        }
        if (cmd === "relay_groups_list") {
          return [
            {
              id: 5,
              name: "Claude 特价",
              platform: "anthropic",
              rateMultiplier: 1,
            },
          ];
        }
        return null;
      },
    );
  });

  it("renders group prices with personal multiplier and switches currency and mode", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const onNavigate = vi.fn();

    render(
      <QueryClientProvider client={client}>
        <PricesPage onNavigate={onNavigate} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Claude 特价")).toBeInTheDocument();
    });
    expect(screen.getByText("claude-sonnet-4")).toBeInTheDocument();
    expect(screen.getByText(/\$2\.40/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "¥ CNY" }));
    expect(screen.getByText(/¥17\.28/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /按模型|By model/ }));
    expect(screen.getByText(/Claude 特价/)).toBeInTheDocument();
  });
});
