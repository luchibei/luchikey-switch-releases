import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});
import { PricesPage } from "@/components/luchikey/prices/PricesPage";

const { mockInvoke, accountState } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  accountState: { signedIn: true },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: accountState.signedIn,
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
}));

describe("PricesPage", () => {
  beforeEach(() => {
    accountState.signedIn = true;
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
        if (
          cmd === "relay_call" &&
          (args?.endpoint === "pricing.list" ||
            args?.endpoint === "pricing.plaza")
        ) {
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

  it("renders 1:1 CNY group prices with personal multiplier and switches view mode", async () => {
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
    expect(screen.getByText(/¥2\.40/)).toBeInTheDocument();
    expect(
      screen.getByText(/充值 ¥1 = \$1 平台美元，以下为实际人民币价格/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "¥ CNY" })).toBeNull();
    expect(screen.queryByRole("button", { name: "$ USD" })).toBeNull();
    expect(screen.queryByText(/展示汇率：1 USD = 7\.2 CNY/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /按模型|By model/ }));
    expect(screen.getByText(/Claude 特价/)).toBeInTheDocument();
    expect(screen.getByText(/¥2\.40/)).toBeInTheDocument();
  });

  it("loads public model plaza while signed out via gateway settings", async () => {
    accountState.signedIn = false;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <PricesPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Claude 特价")).toBeInTheDocument();
    });
    expect(screen.getByText("claude-sonnet-4")).toBeInTheDocument();
    expect(mockInvoke).toHaveBeenCalledWith(
      "relay_call",
      expect.objectContaining({ endpoint: "pricing.plaza" }),
    );
  });

  it("converts official CNY prices using usd_to_cny_rate and renders English discount label", async () => {
    i18n.addResourceBundle(
      "en",
      "translation",
      EDITION_MESSAGES.en,
      true,
      true,
    );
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
          return { model_plaza_enabled: true };
        }
        if (
          cmd === "relay_call" &&
          (args?.endpoint === "pricing.list" ||
            args?.endpoint === "pricing.plaza")
        ) {
          return {
            description: "",
            usd_to_cny_rate: 7.2,
            usd_to_cny_rate_defaulted: false,
            currency: {
              wallet_currency: "USD",
              wallet_unit_value: 1,
              customer_currency: "CNY",
              official_currency: "CNY",
            },
            groups: [
              {
                id: 5,
                name: "Claude 特价",
                description: "",
                platform: "anthropic",
                subscription_type: "standard",
                rate_multiplier: 1,
                user_rate_multiplier: 0.5,
                models: [
                  {
                    name: "claude-sonnet-4",
                    platform: "anthropic",
                    pricing: {
                      billing_mode: "token",
                      input_price: 0.000003,
                      output_price: 0.000015,
                    },
                    official_pricing: {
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
          return { "5": 0.5 };
        }
        if (cmd === "relay_groups_list") {
          return [];
        }
        return null;
      },
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    await i18n.changeLanguage("en");
    try {
      render(
        <QueryClientProvider client={client}>
          <PricesPage onNavigate={vi.fn()} />
        </QueryClientProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText(/In ¥1\.50 \/ 1M/)).toBeInTheDocument();
      });
      expect(screen.getByText(/Official ¥21\.60/)).toBeInTheDocument();
      expect(screen.getByText(/~50% of official/)).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage("zh");
    }
  });

  it("expands collapsed groups beyond the first two when searching", async () => {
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
          return { model_plaza_enabled: true };
        }
        if (
          cmd === "relay_call" &&
          (args?.endpoint === "pricing.list" ||
            args?.endpoint === "pricing.plaza")
        ) {
          return {
            description: "",
            usd_to_cny_rate: 7.2,
            usd_to_cny_rate_defaulted: false,
            currency: { wallet_currency: "USD", wallet_unit_value: 1 },
            groups: [1, 2, 3].map((id) => ({
              id,
              name: `Group ${id}`,
              description: "",
              platform: id === 3 ? "gemini" : "anthropic",
              subscription_type: "standard",
              rate_multiplier: 1,
              user_rate_multiplier: 1,
              models: [
                {
                  name: id === 3 ? "gemini-2.5-pro" : `claude-model-${id}`,
                  platform: id === 3 ? "gemini" : "anthropic",
                  pricing: {
                    billing_mode: "token",
                    input_price: 0.000001,
                    output_price: 0.000002,
                  },
                },
              ],
            })),
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "groups.rates") {
          return {};
        }
        if (cmd === "relay_groups_list") {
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
        <PricesPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Group 3")).toBeInTheDocument();
    });
    // 第 3 个分组默认折叠，搜模型名后自动展开并展示匹配模型
    expect(screen.queryByText("gemini-2.5-pro")).toBeNull();

    const search = screen.getByPlaceholderText(/搜索模型/);
    fireEvent.change(search, { target: { value: "gemini-2.5-pro" } });

    await waitFor(() => {
      expect(screen.getByText("gemini-2.5-pro")).toBeInTheDocument();
    });

    // 搜索激活后仍可手动折叠分组
    fireEvent.click(screen.getByRole("button", { name: /Group 3/ }));
    expect(screen.queryByText("gemini-2.5-pro")).toBeNull();
  });

  it("allows expanding single-group models in byModel view and tags non-subscription unbindable groups as exclusive", async () => {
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
          return { model_plaza_enabled: true };
        }
        if (cmd === "relay_call" && args?.endpoint === "pricing.list") {
          return {
            description: "",
            usd_to_cny_rate: 7.2,
            usd_to_cny_rate_defaulted: false,
            currency: { wallet_currency: "USD", wallet_unit_value: 1 },
            groups: [
              {
                id: 9,
                name: "专属灰度组",
                description: "",
                platform: "anthropic",
                subscription_type: "standard",
                rate_multiplier: 1,
                user_rate_multiplier: 1,
                models: [
                  {
                    name: "claude-opus-4",
                    platform: "anthropic",
                    pricing: {
                      billing_mode: "token",
                      input_price: 0.000015,
                      output_price: 0.000075,
                    },
                  },
                ],
              },
            ],
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "groups.rates") {
          return {};
        }
        if (cmd === "relay_groups_list") {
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
        <PricesPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("专属灰度组")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "按模型" }));

    expect(screen.getByText("专属分组")).toBeInTheDocument();
    expect(screen.queryByText("需开通订阅")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "展开明细" }));
    expect(screen.getByText(/输出 ¥75\.00 \/ 1M/)).toBeInTheDocument();
  });

  it("shows retry when signed-out public settings fail to load", async () => {
    accountState.signedIn = false;
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_call" && args?.endpoint === "settings.public") {
          throw new Error("settings down");
        }
        return null;
      },
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <PricesPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/读取模型价格失败/)).toBeInTheDocument();
    const refreshButtons = screen.getAllByRole("button", { name: "刷新" });
    expect(refreshButtons.length).toBeGreaterThanOrEqual(2);
    for (const btn of refreshButtons) {
      expect(btn).not.toBeDisabled();
    }
  });

  it("normalizes grok/Grok platform filter pills and falls back to input_price for video models", async () => {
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
          return { model_plaza_enabled: true };
        }
        if (cmd === "relay_call" && args?.endpoint === "pricing.list") {
          return {
            description: "",
            usd_to_cny_rate: 7.2,
            usd_to_cny_rate_defaulted: false,
            currency: { wallet_currency: "USD", wallet_unit_value: 1 },
            groups: [
              {
                id: 21,
                name: "Grok 视频通道",
                description: "",
                platform: "grok",
                subscription_type: "standard",
                rate_multiplier: 1,
                user_rate_multiplier: 1,
                models: [
                  {
                    name: "grok-video-1",
                    platform: "Grok",
                    pricing: {
                      billing_mode: "video",
                      per_request_price: null,
                      input_price: 0.000004,
                      output_price: null,
                    },
                  },
                ],
              },
            ],
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "groups.rates") {
          return {};
        }
        if (cmd === "relay_groups_list") {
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
        <PricesPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("grok-video-1")).toBeInTheDocument();
    const grokPills = screen.getAllByRole("button", { name: "Grok" });
    expect(grokPills).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "grok" })).toBeNull();
    expect(screen.getByText(/¥4\.00 \/ 1M/)).toBeInTheDocument();
  });
});
