import { readFileSync } from "node:fs";
import path from "node:path";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  FALLBACK_UPSTREAM_MSG,
  sanitizeClientVisibleErrorText,
} from "@/components/luchikey/usage/usageText";
import {
  formatMirrorDomain,
  quickModelOptionsFor,
} from "@/components/luchikey/home/toolQuickActions";
import { ToolCardDetails } from "@/components/luchikey/home/ToolCardDetails";
import { HomeStatusRow } from "@/components/luchikey/status/HomeStatusRow";
import { UsageLogTable } from "@/components/luchikey/usage/UsageLogTable";
import { ErrorRequestList } from "@/components/luchikey/usage/ErrorRequestList";
import { RequestDetailPanel } from "@/components/usage/RequestDetailPanel";
import { RequestLogTable } from "@/components/usage/RequestLogTable";
import { UsageTab } from "@/tray-panel/UsageTab";
import { SupportCenterProvider } from "@/components/luchikey/support/SupportCenter";
import { WalletCard } from "@/components/luchikey/shell/WalletCard";
import { TitleStrip } from "@/components/luchikey/shell/TitleStrip";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { useSidebarStatus } from "@/hooks/useSidebarStatus";
import { proxyKeys } from "@/lib/query/proxy";
import type { UsageLogsQuery } from "@/components/luchikey/usage/UsageLogList";
import type { UsageLog } from "@/lib/api/relayUsage";
import { createTestQueryClient } from "../../utils/testQueryClient";

const mocks = vi.hoisted(() => ({
  usageErrors: vi.fn(),
  usageDisplaySettings: vi.fn(),
  usagePublicSettings: vi.fn(),
  relayStatus: vi.fn(),
  relaySetPreferredOrigin: vi.fn(),
  relayDashboard: vi.fn(),
  relayKeys: vi.fn(),
  subscriptionsList: vi.fn(),
  profileGet: vi.fn(),
  ticketsSummary: vi.fn(),
  ticketsList: vi.fn(),
  statusOverview: vi.fn(),
  localUsageFirstDate: vi.fn(),
  localUsageSummary: vi.fn(),
  localUsageTrends: vi.fn(),
  localRequestDetail: vi.fn(),
  localRequestLogs: vi.fn(),
  proxyStatus: vi.fn(),
  proxyAppMode: vi.fn(),
  authStatus: vi.fn(),
  account: {
    signedIn: true,
    status: {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchi.cc",
      user: { id: 1, email: "audit@example.com", username: "audit" },
    },
    openLogin: vi.fn(),
    signOut: vi.fn(),
    reportError: vi.fn(),
  },
}));

vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi: {
    errors: mocks.usageErrors,
    displaySettings: mocks.usageDisplaySettings,
    publicSettings: mocks.usagePublicSettings,
  },
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi: {
    status: mocks.relayStatus,
    setPreferredOrigin: mocks.relaySetPreferredOrigin,
    dashboard: mocks.relayDashboard,
    keys: mocks.relayKeys,
  },
}));

vi.mock("@/lib/api/relaySubscriptions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relaySubscriptions")>()),
  subscriptionsApi: {
    list: mocks.subscriptionsList,
  },
}));

vi.mock("@/tray-panel/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/tray-panel/api")>();
  return {
    ...actual,
    trayPanelApi: {
      ...actual.trayPanelApi,
      relaySubscriptionsSummary: mocks.subscriptionsList,
    },
  };
});

vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi: { get: mocks.profileGet },
}));

vi.mock("@/lib/api/relayTickets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayTickets")>()),
  ticketsApi: {
    summary: mocks.ticketsSummary,
    list: mocks.ticketsList,
  },
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => mocks.account,
  useOptionalRelayAccount: () => mocks.account,
  useRelayAccountActions: () => mocks.account,
  useRelayErrorReporter: () =>
    (() => mocks.account)().reportError ?? (() => {}),
}));

vi.mock("@/components/luchikey/account/statusQueries", () => ({
  useChannelStatusOverview: (...args: unknown[]) =>
    mocks.statusOverview(...args),
}));

vi.mock(
  "@/components/luchikey/account/supportQueries",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/luchikey/account/supportQueries")
    >()),
    useTicketsEnabled: () => true,
    useTicketSummary: () => ({ data: { unreadCount: 0, openCount: 0 } }),
  }),
);

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  usageApi: {
    getUsageFirstDate: mocks.localUsageFirstDate,
    getUsageSummary: mocks.localUsageSummary,
    getUsageTrends: mocks.localUsageTrends,
    getRequestDetail: mocks.localRequestDetail,
    getRequestLogs: mocks.localRequestLogs,
  },
}));

vi.mock("@/lib/api/usage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/usage")>()),
  usageApi: {
    getUsageFirstDate: mocks.localUsageFirstDate,
    getUsageSummary: mocks.localUsageSummary,
    getUsageTrends: mocks.localUsageTrends,
    getRequestDetail: mocks.localRequestDetail,
    getRequestLogs: mocks.localRequestLogs,
  },
}));

vi.mock("@/lib/api/proxy", () => ({
  proxyApi: {
    getProxyStatus: mocks.proxyStatus,
    getAppMode: mocks.proxyAppMode,
  },
}));

vi.mock("@/lib/api/auth", () => ({
  authGetStatus: mocks.authStatus,
}));

vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => ({ hasUpdate: false, isDismissed: false, updateInfo: null }),
}));

vi.mock("@/components/luchikey/notices/NoticeBell", () => ({
  NoticeBell: () => null,
}));

beforeAll(async () => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  await i18n.changeLanguage("zh");
});

beforeEach(() => {
  mocks.relayStatus.mockReset().mockResolvedValue(mocks.account.status);
  mocks.relayDashboard.mockReset().mockResolvedValue({
    balance: 50,
    availableBalance: 50,
    activeTemporaryBalance: 0,
    temporaryBalanceExpiresAt: null,
    totalApiKeys: 1,
    activeApiKeys: 1,
    todayRequests: 25,
    todayActualCost: 3.45,
    totalActualCost: 120,
  });
  mocks.relayKeys.mockReset().mockResolvedValue([]);
  mocks.subscriptionsList.mockReset().mockResolvedValue([]);
  mocks.profileGet.mockReset().mockResolvedValue({
    id: 1,
    email: "audit@example.com",
    username: "audit",
    role: "user",
    status: "active",
    balance: 50,
    frozenBalance: 0,
    concurrency: 10,
    createdAt: "2026-01-01T00:00:00Z",
    hasPassword: true,
    oauthProviders: [],
  });
  mocks.usagePublicSettings.mockReset().mockResolvedValue({
    subscriptionEnabled: true,
    supportTicketsEnabled: true,
  });
  mocks.usageDisplaySettings.mockReset().mockResolvedValue({
    showCacheRate: true,
    showUpstreamResponseModel: false,
    showLongContextBadge: true,
  });
  mocks.usageErrors.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 50,
    pages: 1,
  });
  mocks.ticketsSummary.mockReset().mockResolvedValue({
    unreadCount: 0,
    openCount: 0,
    maxOpen: 5,
    categories: [],
    notice: "",
  });
  mocks.ticketsList.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    pages: 1,
  });
  mocks.statusOverview.mockReset().mockReturnValue({
    monitorEnabled: true,
    isError: false,
    isFetching: false,
    error: null,
    dataUpdatedAt: Date.now(),
    refetch: vi.fn(),
    data: {
      mode: "v2",
      overallHealth: "ok",
      degradedCount: 0,
      downCount: 0,
      totalCount: 2,
      dataThrough: null,
      byGroupId: new Map(),
      byGroupName: new Map(),
    },
  });
  mocks.localUsageFirstDate.mockReset().mockResolvedValue(null);
  mocks.localUsageSummary.mockReset().mockResolvedValue({
    totalRequests: 0,
    totalCost: "0",
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheCreationTokens: 0,
    totalCacheReadTokens: 0,
    successRate: 1,
    realTotalTokens: 0,
    cacheHitRate: 0,
  });
  mocks.localUsageTrends.mockReset().mockResolvedValue([]);
  mocks.localRequestDetail.mockReset();
  mocks.localRequestLogs.mockReset();
  mocks.proxyStatus.mockReset().mockResolvedValue({
    running: true,
    uptime_seconds: 10,
  });
  mocks.proxyAppMode.mockReset().mockResolvedValue({ mode: "direct" });
  mocks.authStatus.mockReset().mockResolvedValue({ accounts: [] });
});

describe("P0-1: client-visible error sanitization across usage surfaces", () => {
  it("sanitizes supplier domains, channel/balance leaks, and internal IDs while keeping auth balance errors", () => {
    expect(
      sanitizeClientVisibleErrorText(
        "new-api channel #3 https://relay.packycode.com/v1 预扣费额度失败",
        "upstream_error",
      ),
    ).toBe(FALLBACK_UPSTREAM_MSG);
    expect(
      sanitizeClientVisibleErrorText(
        "cc_switch_upstream_error: sub2api 无可用渠道",
        "upstream",
      ),
    ).toBe(FALLBACK_UPSTREAM_MSG);
    expect(
      sanitizeClientVisibleErrorText("insufficient balance", "upstream"),
    ).toBe(FALLBACK_UPSTREAM_MSG);
    expect(sanitizeClientVisibleErrorText("insufficient balance", "auth")).toBe(
      "insufficient balance",
    );
    expect(
      sanitizeClientVisibleErrorText(
        "See https://docs.anthropic.com/en/api/errors for details",
        "invalid_request",
      ),
    ).toBe("See https://docs.anthropic.com/en/api/errors for details");
  });

  it("scrubs supplier leaks in ErrorRequestList rows", async () => {
    mocks.usageErrors.mockResolvedValue({
      items: [
        {
          id: 99,
          createdAt: "2026-12-16T00:00:00Z",
          model: "gpt-5.4",
          endpoint: "/v1/responses",
          statusCode: 502,
          category: "upstream_error",
          platform: "opencode_go",
          message:
            "openrouter https://secret-vendor.example/v1 remain_quota=0 无可用渠道",
          keyName: "main",
          keyDeleted: false,
          groupName: "OpenAI",
          clientIp: null,
          userAgent: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 50,
      pages: 1,
    });
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <ErrorRequestList
          base={{
            startDate: "2026-12-01",
            endDate: "2026-12-16",
            timezone: "UTC",
            apiKeyId: null,
            groupId: null,
            model: null,
            billingType: null,
            requestType: null,
            billingMode: null,
            nativeCompaction: false,
          }}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(FALLBACK_UPSTREAM_MSG)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("secret-vendor.example");
    expect(document.body.textContent).not.toContain("openrouter");
    expect(document.body.textContent).not.toContain("remain_quota");
  });

  it("scrubs supplier leaks in local proxy RequestDetailPanel and RequestLogTable", async () => {
    const leakyLog = {
      requestId: "local-req-1",
      providerId: "luchikey-codex",
      providerName: "LuchiKey",
      appType: "codex",
      model: "gpt-6.2-sol",
      inputTokens: 100,
      freshInputTokens: 100,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      inputCostUsd: "0",
      outputCostUsd: "0",
      cacheReadCostUsd: "0",
      cacheCreationCostUsd: "0",
      totalCostUsd: "0",
      costMultiplier: "1",
      statusCode: 502,
      latencyMs: 500,
      firstTokenMs: null,
      createdAt: Math.floor(Date.now() / 1000),
      dataSource: "proxy" as const,
      errorMessage:
        "packycode upstream https://vendor.example.org/v1 insufficient account balance",
    };
    mocks.localRequestDetail.mockResolvedValue(leakyLog);
    mocks.localRequestLogs.mockResolvedValue({
      data: [leakyLog],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <RequestDetailPanel requestId="local-req-1" onClose={() => {}} />
        <RequestLogTable
          range={{ preset: "today" }}
          refreshIntervalMs={0}
          columns={["time", "model", "statusCode"]}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(FALLBACK_UPSTREAM_MSG)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("packycode");
    expect(document.body.textContent).not.toContain("vendor.example.org");
    const statusBadges = await screen.findAllByText("502");
    for (const badge of statusBadges) {
      expect(badge.getAttribute("title")).toBe(FALLBACK_UPSTREAM_MSG);
    }
  });
});

describe("P2-2: bundle slimming and SUB2API cleanup invariants", () => {
  it("FirstRunNoticeDialog imports markSeen from @/lib/version instead of @/lib/whatsNew", () => {
    const src = readFileSync(
      path.resolve("src/components/FirstRunNoticeDialog.tsx"),
      "utf8",
    );
    expect(src).toContain('from "@/lib/version"');
    expect(src).not.toContain("@/lib/whatsNew");
  });

  it("usage_records.py uses LUCHIKEY_* environment variables without SUB2API_*", () => {
    const py = readFileSync(
      path.resolve("src/components/luchikey/usage/usage_records.py"),
      "utf8",
    );
    expect(py).toContain("LUCHIKEY_USAGE_URL");
    expect(py).toContain("LUCHIKEY_API_KEY");
    expect(py).not.toContain("SUB2API_");
  });
});

describe("P1-9: background polling and sidebar rerender prevention", () => {
  it("skips hidden ticket polling when cached openCount is 0 and backs off on transient errors", async () => {
    vi.useFakeTimers();
    const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    Object.defineProperty(document, "hidden", {
      value: true,
      configurable: true,
    });

    try {
      const qcZero = createTestQueryClient();
      qcZero.setQueryData(relayQueryKeys.ticketSummary, {
        unreadCount: 0,
        openCount: 0,
        maxOpen: 5,
        categories: [],
        notice: "",
      });
      const { unmount } = render(
        <QueryClientProvider client={qcZero}>
          <SupportCenterProvider>
            <div>child</div>
          </SupportCenterProvider>
        </QueryClientProvider>,
      );

      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(mocks.ticketsSummary).not.toHaveBeenCalled();
      unmount();

      // With openCount > 0 and transient failure, backs off from 30s -> 60s
      const qcOpen = createTestQueryClient();
      qcOpen.setQueryData(relayQueryKeys.ticketSummary, {
        unreadCount: 0,
        openCount: 2,
        maxOpen: 5,
        categories: [],
        notice: "",
      });
      mocks.ticketsSummary.mockRejectedValue(new Error("timeout"));

      render(
        <QueryClientProvider client={qcOpen}>
          <SupportCenterProvider>
            <div>child</div>
          </SupportCenterProvider>
        </QueryClientProvider>,
      );

      await vi.advanceTimersByTimeAsync(30_000);
      expect(mocks.ticketsSummary).toHaveBeenCalledTimes(1);
      // After 1st failure, next retry is at +60s (so +30s should not fire yet)
      await vi.advanceTimersByTimeAsync(30_000);
      expect(mocks.ticketsSummary).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(mocks.ticketsSummary).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      if (originalHidden) {
        Object.defineProperty(document, "hidden", originalHidden);
      }
    }
  });

  it("useSidebarStatus does not re-render when proxy uptime_seconds increments while running stays true", async () => {
    const qc = createTestQueryClient();
    qc.setQueryData(proxyKeys.status, { running: true, uptime_seconds: 10 });
    let renderCount = 0;
    function Probe() {
      renderCount += 1;
      const status = useSidebarStatus({ includeUsage: false });
      return <div>{status.appStatus("codex").mode}</div>;
    }

    render(
      <QueryClientProvider client={qc}>
        <Probe />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(renderCount).toBeGreaterThan(0));
    const settledCount = renderCount;

    act(() => {
      qc.setQueryData(proxyKeys.status, { running: true, uptime_seconds: 12 });
      qc.setQueryData(proxyKeys.status, { running: true, uptime_seconds: 14 });
    });

    expect(renderCount).toBe(settledCount);
  });
});

describe("P1-13: mirror badge, proxy/WS badges, and quick model switcher", () => {
  it("parses mirror domains and quick model presets", () => {
    expect(formatMirrorDomain("https://sub2api.luchi.cc")).toEqual({
      display: "luchi.cc",
      full: "sub2api.luchi.cc",
    });
    expect(quickModelOptionsFor("codex", "gpt-5.4")[0]).toBe("gpt-5.4");
    expect(quickModelOptionsFor("claude", "claude-sonnet-4-6")).toEqual([]);
    // 知道这把 Key 能用什么就只列这些：新版本在前，不混进预设里的老模型
    expect(
      quickModelOptionsFor("codex", "gpt-6.2-sol", [
        "o3",
        "gpt-6.9-sol",
        "gpt-6.2-sol",
        "gpt-6.10-sol",
      ]),
    ).toEqual(["gpt-6.2-sol", "gpt-6.10-sol", "gpt-6.9-sol", "o3"]);
  });

  it("shows mirror domain badge in TitleStrip and switches preferred origin", async () => {
    const user = userEvent.setup();
    mocks.relaySetPreferredOrigin.mockResolvedValue({
      ...mocks.account.status,
      effectiveOrigin: "https://app.luchikey.org",
      preferredOrigin: "https://app.luchikey.org",
    });

    render(<TitleStrip inSettings={false} onOpenSettings={() => {}} />);
    const badge = screen.getByTestId("lk-title-mirror-badge");
    expect(badge).toHaveTextContent("luchi.cc");
    expect(badge).toHaveAttribute("data-origin", "sub2api.luchi.cc");

    await user.click(badge);
    await user.click(
      await screen.findByRole("menuitem", { name: /app\.luchikey\.org/ }),
    );
    expect(mocks.relaySetPreferredOrigin).toHaveBeenCalledWith(
      "https://app.luchikey.org",
    );
  });

  it("renders proxy status badge, Codex WS badge, and quick model dropdown in ToolCardDetails", async () => {
    const user = userEvent.setup();
    const onChangeModel = vi.fn();
    render(
      <ToolCardDetails
        appId="codex"
        mode="relay"
        accountKey={undefined}
        keyNotYours={false}
        model="gpt-6.2-sol"
        modelOptions={["gpt-6.2-sol", "gpt-5.4"]}
        onChangeModel={onChangeModel}
        appMode="route"
        proxyRunning
        codexWebSocket="on"
        onUpgradeCodexWebSocket={() => {}}
        onFixKey={() => {}}
      />,
    );

    expect(screen.getByTestId("lk-tool-proxy-badge")).toHaveTextContent(
      "本地路由 · 运行中",
    );
    expect(screen.getByTestId("lk-codex-ws-badge")).toHaveTextContent("WS");
    expect(screen.queryByTestId("lk-codex-ws-upgrade")).toBeNull();

    await user.click(screen.getByTestId("lk-tool-model-trigger"));
    await user.click(await screen.findByRole("menuitem", { name: "gpt-5.4" }));
    expect(onChangeModel).toHaveBeenCalledWith("gpt-5.4");
  });

  it("renders Codex image group switcher in ToolCardDetails and emits selected target", async () => {
    const user = userEvent.setup();
    const onSelectCodexImageGroup = vi.fn();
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
          currentName: "GPT生图-特惠渠道-5分每张",
          currentPrice: 0.05,
          options: [
            {
              id: "default",
              name: "GPT生图-特惠渠道-5分每张",
              price: 0.05,
              isDefault: true,
            },
            {
              id: 6,
              name: "GPT原生生图",
              price: 0.15,
            },
          ],
        }}
        onSelectCodexImageGroup={onSelectCodexImageGroup}
        onFixKey={() => {}}
      />,
    );

    const trigger = screen.getByTestId("lk-codex-image-group-trigger");
    expect(trigger).toHaveTextContent(
      "生图分组：GPT生图-特惠渠道-5分每张（$0.05/次）",
    );
    await user.click(trigger);
    await user.click(
      await screen.findByRole("menuitem", { name: /GPT原生生图/ }),
    );
    expect(onSelectCodexImageGroup).toHaveBeenCalledWith(6);
  });
});

describe("P1-14: WalletCard subscription meter and tray UsageTab distinction", () => {
  it("displays primary subscription meter on sidebar WalletCard", async () => {
    mocks.subscriptionsList.mockResolvedValue([
      {
        id: 1,
        groupId: 10,
        status: "active",
        dailyUsageUsd: 3,
        weeklyUsageUsd: 0,
        monthlyUsageUsd: 0,
        dailyWindowStart: new Date().toISOString(),
        weeklyWindowStart: null,
        monthlyWindowStart: null,
        expiresAt: "2099-12-31T00:00:00Z",
        group: {
          id: 10,
          name: "Claude 月卡",
          dailyLimitUsd: 10,
          weeklyLimitUsd: null,
          monthlyLimitUsd: null,
        },
      },
    ]);
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <WalletCard onOpenWallet={() => {}} />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "30",
    );
    expect(screen.getByText(/剩 70%/)).toBeInTheDocument();
  });

  it("distinguishes Relay today summary from local proxy stats in tray UsageTab", async () => {
    const qc = createTestQueryClient();
    qc.setDefaultOptions({ queries: { retry: false, staleTime: Infinity } });
    qc.setQueryData(["settings"], {});
    render(
      <QueryClientProvider client={qc}>
        <UsageTab refreshKey={1} visible luchikeySignedIn />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByTestId("tray-relay-today-summary"),
    ).toBeInTheDocument();
    expect(screen.getByText("中转站今日汇总")).toBeInTheDocument();
    expect(screen.getByTestId("tray-relay-today-cost")).toHaveTextContent(
      "$3.45",
    );
    expect(screen.getByTestId("tray-local-usage-header")).toHaveTextContent(
      "本机代理统计",
    );
  });
});

describe("P2-8 & P2-11: UsageLogTable row click / sticky action and HomeStatusRow single button", () => {
  it("expands UsageLogTable row on row click without needing rightmost button", async () => {
    const sampleLog: UsageLog = {
      id: 7,
      requestId: "req-row-click",
      apiKeyId: 1,
      apiKeyName: "我的电脑",
      groupId: 1,
      groupName: "Claude",
      model: "claude-sonnet-4-6",
      responseModel: null,
      reasoningEffort: null,
      serviceTier: null,
      billingTier: null,
      endpoint: "/v1/messages",
      requestType: "stream",
      stream: true,
      nativeCompaction: false,
      billingMode: "token",
      billingType: 0,
      inputTokens: 100,
      outputTokens: 50,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      cacheCreation: { m5: 0, h1: 0, m30: 0, h12: 0 },
      cacheTtlOverridden: false,
      imageCount: 0,
      imageSize: null,
      imageInputSize: null,
      imageOutputSize: null,
      imageSizeSource: null,
      imageSizeBreakdown: null,
      imageInputTokens: 0,
      imageOutputTokens: 0,
      inputCost: 0.001,
      outputCost: 0.002,
      cacheCreationCost: 0,
      cacheReadCost: 0,
      imageInputCost: 0,
      imageOutputCost: 0,
      totalCost: 0.003,
      actualCost: 0.003,
      netActualCost: null,
      refundedAmount: null,
      refundStatus: null,
      rateMultiplier: 1,
      longContext: false,
      customerCostDetails: null,
      durationMs: 900,
      firstTokenMs: 300,
      firstFrameMs: null,
      queueTiming: null,
      ipAddress: "1.2.3.4",
      userAgent: "ua",
      createdAt: "2026-12-16T00:00:00Z",
      upstreamResponseModel: null,
    };
    const logsQuery = {
      data: {
        pages: [
          { items: [sampleLog], total: 1, page: 1, pageSize: 50, pages: 1 },
        ],
        pageParams: [1],
      },
      isError: false,
      isFetching: false,
      isFetchingNextPage: false,
      hasNextPage: false,
      error: null,
      refetch: vi.fn(),
      fetchNextPage: vi.fn(),
    } as unknown as UsageLogsQuery;

    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageLogTable
          logs={logsQuery}
          sort={{ by: "created_at", order: "desc" }}
          onSortChange={vi.fn()}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByText("claude-sonnet-4-6"));
    expect(await screen.findByText("req-row-click")).toBeInTheDocument();
  });

  it("renders a single status button in HomeStatusRow (no duplicate 查看详情 button)", () => {
    const onOpenStatus = vi.fn();
    render(<HomeStatusRow onOpenStatus={onOpenStatus} />);
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    expect(onOpenStatus).toHaveBeenCalledTimes(1);
  });
});
