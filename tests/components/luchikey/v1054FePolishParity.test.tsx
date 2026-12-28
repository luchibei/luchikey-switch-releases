import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../utils/testQueryClient";

const hoisted = vi.hoisted(() => ({
  invoke: vi.fn(),
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
  fetchModelsForConfig: vi.fn(),
  accountKeyContext: vi.fn(),
  runNetworkSelfCheck: vi.fn(),
  relaySetPreferredOrigin: vi.fn(),
  dismissGatewayError: vi.fn(),
  relayAccountState: {
    signedIn: true,
    loading: false,
    status: {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchi.cc",
      effectiveOrigin: "https://luchikeyai.com",
      preferredOrigin: null as string | null,
      availableOrigins: [
        "https://sub2api.luchi.cc",
        "https://sub2api.luchikey.cn",
        "https://sub2api.luchikey.com",
        "https://app.luchikey.org",
        "https://luchikeyai.com",
      ],
      user: { id: 42, email: "tester@example.com", username: "tester" } as {
        id: number;
        email: string;
        username: string;
      } | null,
    },
    openLogin: vi.fn(),
    signOut: vi.fn(),
    reportError: vi.fn(),
    dismissGatewayError: vi.fn(),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: hoisted.invoke,
  isTauri: () => false,
}));

vi.mock("@/lib/toast", () => ({ toast: hoisted.toast }));

vi.mock("@/lib/api/model-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/model-fetch")>()),
  fetchModelsForConfig: hoisted.fetchModelsForConfig,
}));

vi.mock("@/lib/api/networkSelfCheck", () => ({
  runNetworkSelfCheck: hoisted.runNetworkSelfCheck,
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayAccount")>();
  return {
    ...actual,
    relayAccountApi: {
      ...actual.relayAccountApi,
      setPreferredOrigin: hoisted.relaySetPreferredOrigin,
    },
  };
});

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    ...hoisted.relayAccountState,
    dismissGatewayError: hoisted.dismissGatewayError,
  }),
  useOptionalRelayAccount: () => ({
    ...hoisted.relayAccountState,
    dismissGatewayError: hoisted.dismissGatewayError,
  }),
  useRelayAccountActions: () => ({
    ...hoisted.relayAccountState,
    dismissGatewayError: hoisted.dismissGatewayError,
  }),
  useRelayErrorReporter: () =>
    (() => ({
      ...hoisted.relayAccountState,
      dismissGatewayError: hoisted.dismissGatewayError,
    }))().reportError ?? (() => {}),
}));

vi.mock("@/components/luchikey/useRelayActions", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/useRelayActions")
  >()),
  useAccountKeyContext: () => hoisted.accountKeyContext,
}));

vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => ({ hasUpdate: false, isDismissed: false, updateInfo: null }),
}));

vi.mock("@/components/luchikey/notices/NoticeBell", () => ({
  NoticeBell: () => null,
}));

vi.mock("@/components/luchikey/studio/StudioMenu", () => ({
  StudioMenu: () => null,
}));

vi.mock("@/components/luchikey/account/supportQueries", () => ({
  useTicketsEnabled: () => false,
  useTicketSummary: () => ({ data: { unreadCount: 0, openCount: 0 } }),
}));

vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ enabled: false, openTickets: vi.fn() }),
}));

vi.mock("@/components/luchikey/support/contact/ContactCenter", () => ({
  useContactSupport: () => ({ open: vi.fn() }),
}));

vi.mock("@/components/luchikey/wallet/payment/PaymentCenter", () => ({
  usePaymentCenter: () => ({ openOrders: vi.fn() }),
}));

import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { ToolCardDetails } from "@/components/luchikey/home/ToolCardDetails";
import { LoginTitleBar } from "@/components/luchikey/login/LoginTitleBar";
import {
  NetworkSelfCheckPanel,
  buildLocalizedSelfCheckSummary,
} from "@/components/luchikey/NetworkSelfCheckPanel";
import { RelaySetupDialog } from "@/components/luchikey/RelaySetupDialog";
import { AccountMenu } from "@/components/luchikey/shell/AccountMenu";
import { TitleStrip } from "@/components/luchikey/shell/TitleStrip";
import { groupByPlatform } from "@/components/luchikey/status/V2MatrixView";
import type { V2MatrixItem } from "@/components/luchikey/status/V2MatrixRow";
import { ExportUsageButton } from "@/components/luchikey/usage/ExportUsageButton";
import { usageApi } from "@/lib/api/relayUsage";
import {
  getPreferredRelayOrigin,
  resetPreferredRelayOriginForTests,
} from "@/lib/luchikey/relay";

beforeAll(async () => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle("en", "translation", EDITION_MESSAGES.en, true, true);
  await i18n.changeLanguage("zh");
});

beforeEach(async () => {
  await i18n.changeLanguage("zh");
  resetPreferredRelayOriginForTests();
  hoisted.invoke.mockReset();
  hoisted.toast.success.mockReset();
  hoisted.toast.error.mockReset();
  hoisted.toast.info.mockReset();
  hoisted.toast.warning.mockReset();
  hoisted.fetchModelsForConfig.mockReset();
  hoisted.accountKeyContext.mockReset().mockResolvedValue({});
  hoisted.runNetworkSelfCheck.mockReset();
  hoisted.relaySetPreferredOrigin.mockReset();
  hoisted.dismissGatewayError.mockReset();
  hoisted.relayAccountState.signedIn = true;
  hoisted.relayAccountState.status = {
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchi.cc",
    effectiveOrigin: "https://luchikeyai.com",
    preferredOrigin: null,
    availableOrigins: [
      "https://sub2api.luchi.cc",
      "https://sub2api.luchikey.cn",
      "https://sub2api.luchikey.com",
      "https://app.luchikey.org",
      "https://luchikeyai.com",
    ],
    user: { id: 42, email: "tester@example.com", username: "tester" },
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("v1.0.54 PublicSettingsSchema parity", () => {
  it("parses new public settings flags with safe defaults for older gateways", async () => {
    hoisted.invoke.mockResolvedValueOnce({});
    const legacy = await usageApi.publicSettings();
    expect(legacy.invoiceEnabled).toBe(false);
    expect(legacy.availableChannelsEnabled).toBe(false);
    expect(legacy.modelPlazaMode).toBe("v1");
    expect(legacy.apiKeyMultiGroupEnabled).toBe(true);
    expect(legacy.agentResellerEnabled).toBe(false);
    expect(legacy.videoTasksEnabled).toBe(false);

    hoisted.invoke.mockResolvedValueOnce({
      invoice_enabled: true,
      available_channels_enabled: true,
      model_plaza_mode: "v2",
      api_key_multi_group_enabled: false,
      agent_reseller_enabled: true,
      video_tasks_enabled: true,
    });
    const modern = await usageApi.publicSettings();
    expect(modern.invoiceEnabled).toBe(true);
    expect(modern.availableChannelsEnabled).toBe(true);
    expect(modern.modelPlazaMode).toBe("v2");
    expect(modern.apiKeyMultiGroupEnabled).toBe(false);
    expect(modern.agentResellerEnabled).toBe(true);
    expect(modern.videoTasksEnabled).toBe(true);
  });
});

describe("v1.0.54 V2MatrixView linear O(N) groupByPlatform", () => {
  it("preserves gateway platform order, defaults blank to other, and scales linearly", () => {
    const makeItem = (platform: string, id: number): V2MatrixItem =>
      ({ platform, groupId: id }) as unknown as V2MatrixItem;

    const sample = [
      makeItem("openai", 1),
      makeItem("", 2),
      makeItem("anthropic", 3),
      makeItem("openai", 4),
      makeItem("", 5),
    ];
    const grouped = groupByPlatform(sample);
    expect(grouped.map(([p, rows]) => [p, rows.map((r) => r.groupId)])).toEqual(
      [
        ["openai", [1, 4]],
        ["other", [2, 5]],
        ["anthropic", [3]],
      ],
    );

    const platforms = ["anthropic", "openai", "gemini", "deepseek", "qwen"];
    const large = Array.from({ length: 2000 }, (_, idx) =>
      makeItem(platforms[idx % platforms.length]!, idx),
    );
    const largeGrouped = groupByPlatform(large);
    expect(largeGrouped).toHaveLength(5);
    expect(largeGrouped.every(([, rows]) => rows.length === 400)).toBe(true);
  });
});

describe("v1.0.54 RelaySetupDialog stale state & cancellation guard (M6)", () => {
  it("clears stale accountKeyInfo immediately on short/cleared key and ignores late in-flight responses", async () => {
    const KEY_A = "sk-key-aaaa-0123456789";
    const KEY_B = "sk-key-bbbb-0123456789";
    let resolveCtxA!: (val: { codexAllowImageGeneration: boolean }) => void;

    hoisted.fetchModelsForConfig.mockImplementation(async (_origin, key) => {
      if (key === KEY_A) return [{ id: "gpt-6.2-sol", ownedBy: null }];
      throw new Error("network unreachable");
    });
    hoisted.accountKeyContext.mockImplementation((key: string) => {
      if (key === KEY_A) {
        return new Promise((resolve) => {
          resolveCtxA = resolve;
        });
      }
      return Promise.resolve({});
    });

    const user = userEvent.setup();
    const qc = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <RelaySetupDialog open onOpenChange={vi.fn()} initialApp="codex" />
      </QueryClientProvider>,
    );

    const input = screen.getByLabelText("API Key");
    await user.click(input);
    await user.paste(KEY_A);

    await waitFor(() =>
      expect(hoisted.accountKeyContext).toHaveBeenCalledWith(KEY_A),
    );

    // Clear key before KEY_A's accountKeyContext resolves
    await user.clear(input);
    await user.type(input, "short");

    // Late resolution for KEY_A must be ignored by cancelled guard
    await act(async () => {
      resolveCtxA({ codexAllowImageGeneration: false });
      await Promise.resolve();
    });
    expect(screen.queryByText(/当前分组仅支持文字|不支持直接生图/)).toBeNull();

    // Now test resolved warning on KEY_A disappears immediately when switching to KEY_B (which fails check)
    hoisted.accountKeyContext.mockResolvedValue({
      codexAllowImageGeneration: false,
    });
    await user.clear(input);
    await user.click(input);
    await user.paste(KEY_A);

    await waitFor(() =>
      expect(hoisted.accountKeyContext).toHaveBeenCalledWith(KEY_A),
    );
    // Toggle codex image on to observe the warning from KEY_A (accountKeyContext turned it off; flip on to see warn)
    const imgSwitch = screen.getByRole("switch", {
      name: "允许 Codex 直接生图",
    });
    await waitFor(() => expect(imgSwitch).not.toBeChecked());
    await user.click(imgSwitch);
    const warnText = i18n.t("luchikey.setup.codexImageTextOnlyWarn");
    expect(await screen.findByText(warnText)).toBeInTheDocument();

    // Switching to KEY_B immediately clears KEY_A's warning even though KEY_B fails network check
    await user.clear(input);
    await user.click(input);
    await user.paste(KEY_B);
    expect(screen.queryByText(warnText)).toBeNull();

    // Closing dialog clears in-flight state
    rerender(
      <QueryClientProvider client={qc}>
        <RelaySetupDialog
          open={false}
          onOpenChange={vi.fn()}
          initialApp="codex"
        />
      </QueryClientProvider>,
    );
  });
});

describe("v1.0.54 Mirror switcher parity (TitleStrip, LoginTitleBar, AccountMenu)", () => {
  it("shows active hit badge in Auto mode, uses HoverTip without native title, and recovers errored queries on switch", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    const refetchSpy = vi.spyOn(qc, "refetchQueries");

    hoisted.relaySetPreferredOrigin.mockResolvedValue({
      ...hoisted.relayAccountState.status,
      effectiveOrigin: "https://app.luchikey.org",
      preferredOrigin: "https://app.luchikey.org",
    });

    render(
      <QueryClientProvider client={qc}>
        <TitleStrip inSettings={false} onOpenSettings={vi.fn()} />
      </QueryClientProvider>,
    );

    const trigger = screen.getByTestId("lk-title-mirror-badge");
    // No native title= tooltip (uses HoverTip instead)
    expect(trigger).toHaveAttribute("title", "");
    expect(trigger).toHaveTextContent("luchikeyai.com");

    await user.click(trigger);
    const activeBadge = await screen.findByTestId("lk-mirror-active-badge");
    expect(activeBadge).toHaveTextContent("当前");
    expect(
      screen
        .getByTestId("lk-mirror-option-luchikeyai.com")
        .contains(activeBadge),
    ).toBe(true);

    await user.click(screen.getByTestId("lk-mirror-option-app.luchikey.org"));

    await waitFor(() =>
      expect(hoisted.relaySetPreferredOrigin).toHaveBeenCalledWith(
        "https://app.luchikey.org",
      ),
    );
    expect(getPreferredRelayOrigin()).toBe("https://app.luchikey.org");
    expect(hoisted.dismissGatewayError).toHaveBeenCalledTimes(1);
    // Updates cached status so RelayAccountProvider's mirror listener recovers errored queries once without duplicate refetch
    expect(qc.getQueryData(relayQueryKeys.status)).toMatchObject({
      effectiveOrigin: "https://app.luchikey.org",
      preferredOrigin: "https://app.luchikey.org",
    });
    expect(
      refetchSpy.mock.calls.some(
        ([arg]) =>
          Array.isArray((arg as { queryKey?: unknown[] })?.queryKey) &&
          (arg as { queryKey: unknown[] }).queryKey.length === 1 &&
          (arg as { queryKey: unknown[] }).queryKey[0] ===
            relayQueryKeys.all[0],
      ),
    ).toBe(false);
  });

  it("falls back to refetching errored queries directly when mirror signature is unchanged", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    const refetchSpy = vi.spyOn(qc, "refetchQueries");

    hoisted.relaySetPreferredOrigin.mockResolvedValueOnce({
      ...hoisted.relayAccountState.status,
      effectiveOrigin: "https://luchikeyai.com",
      preferredOrigin: null,
    });

    render(
      <QueryClientProvider client={qc}>
        <TitleStrip inSettings={false} onOpenSettings={vi.fn()} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByTestId("lk-title-mirror-badge"));
    await user.click(
      await screen.findByTestId("lk-mirror-option-luchikeyai.com"),
    );
    await waitFor(() =>
      expect(refetchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          queryKey: relayQueryKeys.all,
        }),
      ),
    );
  });

  it("renders pre-login mirror switcher in LoginTitleBar even when signed out", async () => {
    hoisted.relayAccountState.signedIn = false;
    hoisted.relayAccountState.status = {
      ...hoisted.relayAccountState.status,
      signedIn: false,
      user: null,
      effectiveOrigin: "https://sub2api.luchi.cc",
    };
    hoisted.relaySetPreferredOrigin.mockResolvedValue({
      ...hoisted.relayAccountState.status,
      effectiveOrigin: "https://luchikeyai.com",
      preferredOrigin: "https://luchikeyai.com",
    });

    const user = userEvent.setup();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <LoginTitleBar />
      </QueryClientProvider>,
    );

    const loginMirror = screen.getByTestId("lk-login-mirror-badge");
    expect(loginMirror).toHaveTextContent("luchi.cc");
    await user.click(loginMirror);
    await user.click(
      await screen.findByTestId("lk-mirror-option-luchikeyai.com"),
    );
    expect(hoisted.relaySetPreferredOrigin).toHaveBeenCalledWith(
      "https://luchikeyai.com",
    );
  });

  it("provides narrow-window mirror submenu inside AccountMenu", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <AccountMenu />
      </QueryClientProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: /tester@example\.com/ }),
    );
    const submenu = await screen.findByTestId("lk-account-mirror-submenu");
    expect(submenu.className).toContain("min-[980px]:hidden");
    expect(submenu).toHaveTextContent("luchikeyai.com");
  });
});

describe("v1.0.54 ExportUsageButton server-side CSV & fallback", () => {
  const sampleQuery = {
    startDate: "2026-12-19T00:00:00.000Z",
    endDate: "2026-12-20T00:00:00.000Z",
    timezone: "Asia/Shanghai",
    apiKeyId: 5,
    groupId: null,
    model: "claude-sonnet-4",
    requestType: null,
    billingMode: null,
    billingType: null,
    nativeCompaction: false,
  };
  const sampleSpan = {
    startDate: sampleQuery.startDate,
    endDate: sampleQuery.endDate,
  };

  it("uses single-request relay_export_usage_csv when supported", async () => {
    hoisted.invoke.mockResolvedValueOnce({
      saved: true,
      path: "C:/Exports/usage.csv",
      filename: "usage.csv",
    });

    const user = userEvent.setup();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <ExportUsageButton query={sampleQuery} span={sampleSpan} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "导出 CSV" }));
    await waitFor(() =>
      expect(hoisted.invoke).toHaveBeenCalledWith("relay_export_usage_csv", {
        query: {
          start_date: sampleQuery.startDate,
          end_date: sampleQuery.endDate,
          timezone: "Asia/Shanghai",
          api_key_id: "5",
          model: "claude-sonnet-4",
        },
      }),
    );
    expect(hoisted.toast.success).toHaveBeenCalledWith(
      "已导出 CSV 到 C:/Exports/usage.csv",
    );
  });

  it("falls back to paginated client export on 404, but does NOT fall back on 429 rate limit", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();

    // 429 rate limit must fail immediately without client fallback
    hoisted.invoke.mockRejectedValueOnce({
      kind: "rateLimited",
      status: 429,
      retryAfter: 10,
      message: "too many requests",
    });

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <ExportUsageButton query={sampleQuery} span={sampleSpan} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "导出 CSV" }));
    await waitFor(() => expect(hoisted.toast.error).toHaveBeenCalledTimes(1));
    expect(hoisted.invoke).toHaveBeenCalledTimes(1);

    // 404 notFound falls back cleanly to client export
    hoisted.invoke.mockReset();
    hoisted.toast.info.mockReset();
    hoisted.invoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_export_usage_csv") {
          throw { kind: "notFound", status: 404, message: "not found" };
        }
        if (cmd === "relay_call" && args?.endpoint === "settings.public") {
          return {};
        }
        if (cmd === "relay_call" && args?.endpoint === "usage.list") {
          return { items: [], total: 0, page: 1, page_size: 100, pages: 1 };
        }
        return null;
      },
    );

    rerender(
      <QueryClientProvider client={qc}>
        <ExportUsageButton query={sampleQuery} span={sampleSpan} />
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole("button", { name: "导出 CSV" }));
    await waitFor(() =>
      expect(hoisted.invoke).toHaveBeenCalledWith(
        "relay_call",
        expect.objectContaining({ endpoint: "usage.list" }),
      ),
    );
    expect(hoisted.toast.info).toHaveBeenCalledWith("这段时间没有可导出的记录");
  });
});

describe("v1.0.54 i18n polish: ToolCardDetails English price & NetworkSelfCheckPanel localized summary + regional hint", () => {
  it("renders localized English per-image price without Chinese characters in ToolCardDetails", async () => {
    await i18n.changeLanguage("en");
    const user = userEvent.setup();
    render(
      <ToolCardDetails
        appId="codex"
        mode="relay"
        accountKey={undefined}
        keyNotYours={false}
        model="gpt-6.3-astra"
        codexImageEnabled
        codexGroupImageSupport
        onToggleCodexImage={() => {}}
        codexImageSelection={{
          canSwitch: true,
          currentId: "default",
          currentName: "Fast Image",
          currentPrice: 0.05,
          options: [
            { id: "default", name: "Fast Image", price: 0.05, isDefault: true },
            { id: 6, name: "HD Image", price: 0.15 },
          ],
        }}
        onSelectCodexImageGroup={vi.fn()}
        onFixKey={() => {}}
      />,
    );

    await user.click(screen.getByTestId("lk-codex-image-group-trigger"));
    const hdItem = await screen.findByRole("menuitem", { name: /HD Image/ });
    expect(hdItem).toHaveTextContent("$0.15/img");
    expect(hdItem.textContent).not.toContain("次");
  });

  it("forwards effectiveOrigin to checkRelayKey when testing connectivity from ToolCardDetails", async () => {
    hoisted.fetchModelsForConfig.mockResolvedValueOnce([
      { id: "claude-sonnet-4-5", ownedBy: null },
    ]);
    const user = userEvent.setup();
    render(
      <ToolCardDetails
        appId="claude"
        mode="relay"
        configuredKey="sk-origin-check-123456"
        accountKey={undefined}
        keyNotYours={false}
        model="claude-sonnet-4-5"
        onFixKey={() => {}}
      />,
    );

    await user.click(screen.getByRole("button", { name: "测试连通性" }));
    await waitFor(() =>
      expect(hoisted.fetchModelsForConfig).toHaveBeenCalledWith(
        "https://luchikeyai.com",
        "sk-origin-check-123456",
      ),
    );
    expect(hoisted.fetchModelsForConfig).toHaveBeenCalledTimes(1);
  });

  it("renders localized English self-check summary and advisory Shanghai regional hint", async () => {
    await i18n.changeLanguage("en");
    const report = {
      checkedAt: "2026-12-20T12:00:00Z",
      proxyRunning: true,
      proxyPort: 15721,
      loopbackReachable: true,
      loopbackConflict: null,
      systemProxyDetected: null,
      preferredOrigin: "https://luchikeyai.com",
      wsProbeOk: true,
      wsProbeLatencyMs: 88,
      wsProbeError: null,
      origins: [
        {
          origin: "https://luchikeyai.com",
          ok: true,
          statusCode: 200,
          latencyMs: 42,
          error: null,
        },
        {
          origin: "https://sub2api.luchi.cc",
          ok: false,
          statusCode: null,
          latencyMs: null,
          error: "timeout",
        },
      ],
      summary:
        "镜像域 1/2 可达（推荐 https://luchikeyai.com）；本地代理 :15721 正常",
    };
    hoisted.runNetworkSelfCheck.mockResolvedValueOnce(report);
    hoisted.invoke.mockImplementationOnce(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (
          cmd === "relay_call" &&
          args?.endpoint === "network.preferredEndpoint"
        ) {
          return {
            region: "shanghai",
            preferred_endpoint: "https://luchikeyai.com",
          };
        }
        return null;
      },
    );

    const summaryText = buildLocalizedSelfCheckSummary(
      report,
      i18n.t.bind(i18n),
    );
    expect(summaryText).toContain("Mirrors 1/2 reachable");
    expect(summaryText).toContain("Local proxy :15721 OK");
    expect(summaryText).toContain("WS handshake OK");
    expect(summaryText).not.toContain("镜像域");

    const user = userEvent.setup();
    render(<NetworkSelfCheckPanel />);
    await user.click(screen.getByTestId("network-self-check-run"));

    const summaryEl = await screen.findByTestId("network-self-check-summary");
    expect(summaryEl).toHaveTextContent("Mirrors 1/2 reachable");
    expect(summaryEl.textContent).not.toContain("镜像域");

    const regionalEl = await screen.findByTestId(
      "network-self-check-regional-hint",
    );
    expect(regionalEl).toHaveTextContent("Shanghai");
    expect(regionalEl).toHaveTextContent("https://luchikeyai.com");
  });
});
