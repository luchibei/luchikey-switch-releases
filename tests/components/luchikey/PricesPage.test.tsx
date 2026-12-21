import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});
import { PricesPage } from "@/components/luchikey/prices/PricesPage";

const { mockInvoke, accountState, contactOpen } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  accountState: { signedIn: true },
  contactOpen: vi.fn(),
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

vi.mock("@/components/luchikey/support/contact/ContactCenter", () => ({
  useContactSupport: () => ({
    open: contactOpen,
    channels: [],
    loading: false,
  }),
}));

describe("PricesPage", () => {
  beforeEach(() => {
    window.localStorage.clear();
    accountState.signedIn = true;
    contactOpen.mockReset();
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
              wallet_currency: "CNY",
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
    expect(screen.getByRole("button", { name: "¥ CNY" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "$ USD" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.queryByText(/展示汇率：1 USD = 7\.2 CNY/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "$ USD" }));
    expect(screen.getByText(/\$0\.3333/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "¥ CNY" }));
    expect(screen.getByText(/¥2\.40/)).toBeInTheDocument();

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
        expect(screen.getByText(/In ¥10\.80 \/ 1M/)).toBeInTheDocument();
      });
      expect(screen.getByText(/Official In ¥21\.60 \/ 1M/)).toBeInTheDocument();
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
            currency: { wallet_currency: "CNY", wallet_unit_value: 1 },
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
            currency: { wallet_currency: "CNY", wallet_unit_value: 1 },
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

  describe("without groups", () => {
    /** 价格表里一个分组都没有；网关开着订阅，支付开关按 `payment`（网关原样的字段） */
    function serveNoGroups(payment: {
      payment_enabled: boolean;
      payment_balance_disabled?: boolean;
    }) {
      const defaults = mockInvoke.getMockImplementation();
      mockInvoke.mockImplementation(
        async (cmd: string, args?: { endpoint?: string }) => {
          if (cmd === "relay_call" && args?.endpoint === "settings.public") {
            return { subscription_enabled: true, ...payment };
          }
          if (cmd === "relay_call" && args?.endpoint === "pricing.list") {
            return {
              description: "",
              usd_to_cny_rate: 7.2,
              usd_to_cny_rate_defaulted: false,
              currency: { wallet_currency: "USD", wallet_unit_value: 1 },
              groups: [],
            };
          }
          return defaults?.(cmd, args);
        },
      );
    }

    /**
     * 渲染，等设置和价格表都读到。价格表要等登录状态有了才去取：之前也是「没有分组」这一屏，
     * 中间还会换成占位，所以不能只等这句话出现
     */
    async function renderSettled(onNavigate = vi.fn()) {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={client}>
          <PricesPage onNavigate={onNavigate} />
        </QueryClientProvider>,
      );
      await waitFor(() => {
        expect(
          client.getQueryState(relayQueryKeys.publicSettings)?.status,
        ).toBe("success");
        expect(client.getQueryState(relayQueryKeys.pricing)?.status).toBe(
          "success",
        );
      });
      expect(
        await screen.findByText("当前还没有可用的分组"),
      ).toBeInTheDocument();
    }

    it.each([
      ["online payment is on", { payment_enabled: true }],
      [
        "only balance top-ups are off (subscriptions still sell)",
        { payment_enabled: true, payment_balance_disabled: true },
      ],
    ])("offers 开通订阅 when %s", async (_case, payment) => {
      serveNoGroups(payment);
      const onNavigate = vi.fn();
      await renderSettled(onNavigate);
      fireEvent.click(screen.getByRole("button", { name: "开通订阅" }));
      expect(onNavigate).toHaveBeenCalledWith("lkWallet");
    });

    it("leaves out 开通订阅 when the gateway turned online payment off", async () => {
      serveNoGroups({ payment_enabled: false });
      await renderSettled();
      // 订阅开着也付不了款：只留「联系客服」
      expect(
        screen.queryByRole("button", { name: "开通订阅" }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "联系客服" }),
      ).toBeInTheDocument();
    });

    it("opens contact dialog instead of navigating to lkAccount when no groups", async () => {
      serveNoGroups({ payment_enabled: false });
      const onNavigate = vi.fn();
      await renderSettled(onNavigate);
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "联系客服" }));
      expect(contactOpen).toHaveBeenCalledWith({
        topic: "没有可用的分组",
      });
      expect(onNavigate).not.toHaveBeenCalledWith("lkAccount");
    });
  });

  describe("Batch 2 prices parity", () => {
    it("renders markdown description when signed out and when signed in with public plaza", async () => {
      accountState.signedIn = false;
      mockInvoke.mockImplementation(
        async (cmd: string, args?: { endpoint?: string }) => {
          if (cmd === "relay_call" && args?.endpoint === "settings.public") {
            return {
              model_plaza_enabled: true,
              model_plaza_require_auth: false,
            };
          }
          if (cmd === "relay_call" && args?.endpoint === "pricing.plaza") {
            return {
              description: "## 计价说明\n按量计费",
              usd_to_cny_rate: 7.2,
              groups: [],
            };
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
      expect(
        await screen.findByRole("heading", { name: "计价说明" }),
      ).toBeInTheDocument();
    });

    it("shows ContactSupportLink on load error and fetches plaza description for signed-in users even when require_auth=true (P1-6)", async () => {
      mockInvoke.mockImplementation(
        async (cmd: string, args?: { endpoint?: string }) => {
          if (cmd === "relay_account_status") {
            return {
              signedIn: true,
              remembered: true,
              twoFactorPending: false,
              host: "sub2api.luchikey.com",
              user: { id: 1, email: "u@e.com", username: "" },
            };
          }
          if (cmd === "relay_call" && args?.endpoint === "settings.public") {
            return {
              model_plaza_enabled: true,
              model_plaza_require_auth: true,
            };
          }
          if (cmd === "relay_call" && args?.endpoint === "pricing.list") {
            throw {
              kind: "forbidden",
              reason: "BACKEND_MODE_ADMIN_ONLY",
              message: "admin only",
            };
          }
          if (cmd === "relay_call" && args?.endpoint === "pricing.plaza") {
            return {
              description: "## 会员说明",
              usd_to_cny_rate: 7.2,
              groups: [],
            };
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
      await screen.findByText("站点当前只开放 API 调用，价格详情请联系客服");
      const supportBtn = await screen.findByRole("button", {
        name: "联系客服",
      });
      fireEvent.click(supportBtn);
      expect(contactOpen).toHaveBeenCalledWith(
        expect.objectContaining({
          topic: "模型价格没加载出来",
          detail: undefined,
        }),
      );
      expect(
        mockInvoke.mock.calls.some(
          ([cmd, args]) =>
            cmd === "relay_call" &&
            (args as { endpoint?: string })?.endpoint === "pricing.plaza",
        ),
      ).toBe(true);
    });

    it("supports group, rate, image-only filters, expanded search, allow_image_generation badge, and reset", async () => {
      mockInvoke.mockImplementation(
        async (cmd: string, args?: { endpoint?: string }) => {
          if (cmd === "relay_account_status") {
            return {
              signedIn: true,
              remembered: true,
              twoFactorPending: false,
              host: "sub2api.luchikey.com",
              user: { id: 1, email: "u@e.com", username: "" },
            };
          }
          if (cmd === "relay_call" && args?.endpoint === "settings.public") {
            return { model_plaza_enabled: false };
          }
          if (cmd === "relay_call" && args?.endpoint === "pricing.list") {
            return {
              description: "",
              usd_to_cny_rate: 7.2,
              groups: [
                {
                  id: 1,
                  name: "Claude 组",
                  description: "主力通道",
                  platform: "anthropic",
                  rate_multiplier: 1,
                  allow_image_generation: false,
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
                {
                  id: 2,
                  name: "生图组",
                  description: "画图专用",
                  platform: "openai",
                  rate_multiplier: 0.5,
                  allow_image_generation: true,
                  models: [
                    {
                      name: "gpt-image-1",
                      platform: "openai",
                      pricing: {
                        billing_mode: "image",
                        intervals: [
                          {
                            min_tokens: 0,
                            tier_label: "1K",
                            per_request_price: 0.134,
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            };
          }
          if (cmd === "relay_call" && args?.endpoint === "groups.rates") {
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

      await screen.findByText("Claude 组");
      expect(screen.getByText("支持生图")).toBeInTheDocument();
      expect(
        screen.getByText(/价格仅供参考，实际扣费以用量记录为准/),
      ).toBeInTheDocument();

      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "仅看生图" }));
      expect(screen.queryByText("claude-sonnet-4")).toBeNull();
      expect(screen.getByText("gpt-image-1")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "重置筛选" }));
      expect(screen.getByText("claude-sonnet-4")).toBeInTheDocument();
      const copyBtns = screen.getAllByRole("button", { name: "复制模型名" });
      expect(copyBtns[0].className).toContain("h-7");
      expect(copyBtns[0].className).toContain("w-7");
    });

    it("falls back to pricingQuery.data.description when signed in with modelPlazaRequireAuth", async () => {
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
              model_plaza_require_auth: true,
            };
          }
          if (cmd === "relay_call" && args?.endpoint === "pricing.list") {
            return {
              description: "受保护广场说明",
              usd_to_cny_rate: 7.2,
              usd_to_cny_rate_defaulted: false,
              currency: { wallet_currency: "USD", wallet_unit_value: 1 },
              groups: [],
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

      expect(await screen.findByText("受保护广场说明")).toBeInTheDocument();
    });

    it("switches to Available Channels tab when enabled and hides it by default", async () => {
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
              available_channels_enabled: true,
            };
          }
          if (cmd === "relay_call" && args?.endpoint === "pricing.list") {
            return {
              description: "",
              usd_to_cny_rate: 7.2,
              usd_to_cny_rate_defaulted: false,
              currency: { wallet_currency: "USD", wallet_unit_value: 1 },
              groups: [],
            };
          }
          if (cmd === "relay_call" && args?.endpoint === "channels.available") {
            return [
              {
                id: 11,
                name: "OpenAI 专线",
                platform: "openai",
                status: "active",
                description: "低延迟直连",
                group_ids: [1],
                group_names: ["Codex 标准"],
                models: ["gpt-6.2-sol", "gpt-5"],
                rate_multiplier: 0.8,
              },
            ];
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

      const user = userEvent.setup();
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={client}>
          <PricesPage onNavigate={vi.fn()} />
        </QueryClientProvider>,
      );

      const channelsTab = await screen.findByRole("button", {
        name: "可用渠道",
      });
      await user.click(channelsTab);

      expect(
        await screen.findByTestId("lk-available-channels-view"),
      ).toBeInTheDocument();
      expect(screen.getByText("OpenAI 专线")).toBeInTheDocument();
      expect(screen.getByText("Codex 标准")).toBeInTheDocument();
      expect(screen.getByText("gpt-6.2-sol")).toBeInTheDocument();
    });

    it("ranks ByModelList cheapest group by active timePricing effective rate rather than base rate", async () => {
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
              server_timezone: "UTC",
              server_utc_offset: "+00:00",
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
              currency: null,
              groups: [
                {
                  id: 1,
                  name: "低基础价分时翻倍",
                  description: "",
                  platform: "anthropic",
                  subscription_type: "standard",
                  rate_multiplier: 0.8,
                  models: [
                    {
                      name: "claude-sonnet-4",
                      platform: "anthropic",
                      pricing: {
                        billing_mode: "token",
                        input_price: 0.000003,
                        output_price: 0.000015,
                      },
                      time_pricing: {
                        timezone: "UTC",
                        weekdays_only: false,
                        periods: [
                          {
                            start_time: "00:00",
                            end_time: "00:00",
                            multiplier: 2,
                          },
                        ],
                      },
                    },
                  ],
                },
                {
                  id: 2,
                  name: "恒定平价组",
                  description: "",
                  platform: "anthropic",
                  subscription_type: "standard",
                  rate_multiplier: 1,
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

      await screen.findByText("低基础价分时翻倍");
      fireEvent.click(screen.getByRole("button", { name: /按模型|By model/ }));

      expect(
        await screen.findByText(/最划算：恒定平价组（1×）/),
      ).toBeInTheDocument();
      expect(screen.getByText(/输入 \$3\.00/)).toBeInTheDocument();
    });

    it("hides Available Channels tab when available_channels_enabled is absent and loads V2 performance on expanded group", async () => {
      mockInvoke.mockImplementation(
        async (
          cmd: string,
          args?: {
            endpoint?: string;
            args?: { query?: Record<string, string> };
          },
        ) => {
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
              mode: "v2",
              performance_enabled: true,
              usd_to_cny_rate: 7.2,
              usd_to_cny_rate_defaulted: false,
              currency: null,
              groups: [
                {
                  id: 7,
                  name: "V2 高速组",
                  description: "",
                  platform: "anthropic",
                  subscription_type: "standard",
                  rate_multiplier: 1,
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
          if (
            cmd === "relay_call" &&
            args?.endpoint === "pricing.performance"
          ) {
            return {
              start: "2026-12-20T00:00:00Z",
              bucket_seconds: 3600,
              summary: {
                success_rate: 99.6,
                avg_ttft_ms: 380,
                avg_latency_ms: 1420,
              },
              buckets: [],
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

      expect(await screen.findByText("V2 高速组")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "可用渠道" })).toBeNull();
      const perf = await screen.findByTestId("lk-group-perf-7");
      expect(perf).toHaveTextContent("成功率 99.6%");
      expect(perf).toHaveTextContent("首字 380ms");
      expect(perf).toHaveTextContent("平均耗时 1.42s");

      // Group-level performance request must NOT send platform without model
      const perfCall = mockInvoke.mock.calls.find(
        (call) =>
          call[0] === "relay_call" &&
          (call[1] as { endpoint?: string })?.endpoint ===
            "pricing.performance",
      );
      expect(perfCall?.[1]).toEqual({
        endpoint: "pricing.performance",
        args: { query: { group_id: "7" } },
      });
    });

    it("renders <=1% success_rate as severe failure instead of multiplying by 100", async () => {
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
              available_channels_enabled: false,
              model_plaza_mode: "v2",
            };
          }
          if (cmd === "relay_call" && args?.endpoint === "pricing.list") {
            return {
              description: "",
              mode: "v2",
              performance_enabled: true,
              usd_to_cny_rate: 7.2,
              usd_to_cny_rate_defaulted: false,
              currency: null,
              groups: [
                {
                  id: 9,
                  name: "故障组",
                  description: "",
                  platform: "anthropic",
                  subscription_type: "standard",
                  rate_multiplier: 1,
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
          if (
            cmd === "relay_call" &&
            args?.endpoint === "pricing.performance"
          ) {
            return {
              start: "2026-12-20T00:00:00Z",
              bucket_seconds: 3600,
              summary: {
                success_rate: 1.0,
                avg_ttft_ms: 950,
                avg_latency_ms: 4200,
              },
              buckets: [],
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

      const perf = await screen.findByTestId("lk-group-perf-9");
      expect(perf).toHaveTextContent("成功率 1.0%");
      expect(perf).not.toHaveTextContent("100.0%");
    });
  });
});
