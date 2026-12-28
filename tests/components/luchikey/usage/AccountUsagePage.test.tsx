import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { UsageLog } from "@/lib/api/relayUsage";
import { spanFor } from "@/lib/luchikey/usageRange";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const usageApi = vi.hoisted(() => ({
  list: vi.fn(),
  stats: vi.fn(),
  snapshot: vi.fn(),
  errors: vi.fn(),
  errorDetail: vi.fn(),
  publicSettings: vi.fn(),
  exportCsv: vi.fn(),
  saveCsv: vi.fn(),
  keyDaily: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  keys: vi.fn(),
  groups: vi.fn(),
  dashboard: vi.fn(),
}));
const trafficApi = vi.hoisted(() => ({
  report: vi.fn(),
  keys: vi.fn(),
}));
const usageLogApi = vi.hoisted(() => ({
  timing: vi.fn(),
}));
const profileApi = vi.hoisted(() => ({
  get: vi.fn(),
}));
const subscriptionsApi = vi.hoisted(() => ({
  list: vi.fn(),
}));
const account = vi.hoisted(() => ({
  reportError: vi.fn(),
  loading: false,
  openLogin: vi.fn(),
  status: {
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  } as {
    signedIn: boolean;
    remembered: boolean;
    twoFactorPending: boolean;
    host: string;
    user: { id: number; email: string; username: string } | null;
  } | null,
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayTraffic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayTraffic")>()),
  trafficApi,
}));
vi.mock("@/lib/api/relayUsageLog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsageLog")>()),
  usageLogApi,
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
vi.mock("@/lib/api/relaySubscriptions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relaySubscriptions")>()),
  subscriptionsApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => vi.fn(),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { AccountUsagePage } from "@/components/luchikey/usage/AccountUsagePage";

const log = (id: number, model: string): UsageLog => ({
  id,
  requestId: `req-${id}`,
  apiKeyId: 5,
  apiKeyName: "我的电脑",
  groupId: 3,
  groupName: "Claude 标准",
  model,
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
  inputTokens: 1200,
  outputTokens: 340,
  cacheCreationTokens: 0,
  cacheReadTokens: 800,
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
  inputCost: 0.0036,
  outputCost: 0.0051,
  cacheCreationCost: 0,
  cacheReadCost: 0.00024,
  imageInputCost: 0,
  imageOutputCost: 0,
  totalCost: 0.00894,
  actualCost: 0.00894,
  netActualCost: null,
  refundedAmount: null,
  refundStatus: null,
  rateMultiplier: 1,
  longContext: false,
  customerCostDetails: null,
  durationMs: 2100,
  firstTokenMs: 640,
  firstFrameMs: null,
  queueTiming: null,
  ipAddress: "203.0.113.8",
  userAgent: "claude-cli/2.0",
  createdAt: "2026-11-24T07:30:00Z",
});

const LOGS = [log(1, "claude-sonnet-4-5"), log(2, "gpt-5")];

function renderPage() {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <AccountUsagePage switcher={<span>switch</span>} />
    </QueryClientProvider>,
  );
  return client;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  relayAccountApi.keys.mockReset().mockResolvedValue([]);
  relayAccountApi.groups.mockReset().mockResolvedValue([]);
  relayAccountApi.dashboard.mockReset().mockResolvedValue({
    rpm: 12,
    tpm: 34567,
  });
  profileApi.get.mockReset().mockResolvedValue({
    id: 1,
    email: "user@example.com",
    username: "",
    role: "user",
    status: "active",
    balance: 10,
    concurrency: 5,
    createdAt: "2026-01-01T00:00:00Z",
    avatarUrl: null,
    balanceNotify: {
      enabled: false,
      thresholdType: "fixed",
      threshold: null,
      extraEmails: [],
    },
    totalRecharged: 0,
    emailBound: true,
    thirdParty: {
      google: false,
      github: false,
      linuxdo: false,
      oidc: false,
      wechat: false,
      qq: false,
      dingtalk: false,
    },
  });
  usageApi.stats.mockReset().mockResolvedValue({
    requests: 1284,
    inputTokens: 2_000_000,
    outputTokens: 300_000,
    cacheCreationTokens: 50_000,
    cacheReadTokens: 50_000,
    totalTokens: 2_400_000,
    standardCost: 15,
    actualCost: 12.3456,
    averageDurationMs: 2300,
    endpoints: [
      {
        name: "/v1/messages",
        requests: 1000,
        totalTokens: 2_000_000,
        actualCost: 10,
      },
    ],
  });
  usageApi.snapshot.mockReset().mockResolvedValue({
    trend: [
      {
        bucket: "2026-11-23",
        requests: 4,
        totalTokens: 10,
        standardCost: 1,
        actualCost: 1,
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
      },
      {
        bucket: "2026-11-24",
        requests: 6,
        totalTokens: 20,
        standardCost: 2,
        actualCost: 2,
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
      },
    ],
    models: [
      {
        name: "claude-sonnet-4-5",
        requests: 6,
        totalTokens: 20,
        standardCost: 2,
        actualCost: 2,
      },
      {
        name: "gpt-5",
        requests: 4,
        totalTokens: 10,
        standardCost: 1,
        actualCost: 1,
      },
    ],
    groups: [],
  });
  usageApi.list.mockReset().mockResolvedValue({
    items: LOGS,
    total: 2,
    page: 1,
    pageSize: 50,
    pages: 1,
  });
  usageApi.publicSettings.mockReset().mockResolvedValue({
    errorRequestsVisible: false,
  });
  usageApi.errors.mockReset();
  usageApi.errorDetail.mockReset();
  usageApi.exportCsv
    .mockReset()
    .mockRejectedValue({ kind: "notFound", status: 404, message: "Not Found" });
  usageApi.saveCsv.mockReset().mockResolvedValue("C:/x/usage.csv");
  trafficApi.report.mockReset().mockResolvedValue({
    uploadBytes: 0,
    downloadBytes: 0,
    totalBytes: 0,
    requests: 0,
    items: [],
    trend: [],
    hasMore: false,
    nextCursor: null,
    period: "month",
    start: "2026-11-01",
    end: "2026-11-30",
    timezone: "Asia/Shanghai",
    recordedSince: null,
  });
  trafficApi.keys.mockReset().mockResolvedValue([]);
  usageLogApi.timing.mockReset().mockResolvedValue({
    totalMs: null,
    ttftMs: null,
    queueMs: null,
    upstreamWaitMs: null,
    streamMs: null,
    attempts: null,
    stages: [],
  });
  account.reportError.mockReset();
  account.loading = false;
  account.status = {
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  };
  subscriptionsApi.list.mockReset().mockResolvedValue([]);
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  toast.warning.mockReset();
});

afterEach(() => localStorage.clear());

describe("AccountUsagePage", () => {
  it("shows the totals, the trend, the breakdown and the records", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText("1,284")).toBeInTheDocument();
    expect(screen.getByText("$12.3456")).toBeInTheDocument();
    expect(screen.getByText("标准价 $15.0000")).toBeInTheDocument();
    // P1-3: 不再硬编码「¥1 = $1 平台美元」，默认 USD 钱包不显示 1:1 CNY 提示
    expect(screen.queryByText("¥1 = $1 平台美元")).toBeNull();
    expect(
      await screen.findByRole("img", { name: /^花费趋势：/ }),
    ).toBeInTheDocument();
    const records = await screen.findByRole("button", {
      name: /^claude-sonnet-4-5/,
    });
    expect(records).toHaveAttribute("aria-expanded", "false");
    await user.click(records);
    expect(records).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("req-1")).toBeInTheDocument();
    expect(screen.getByText("共 2 条")).toBeInTheDocument();
  });

  it("asks to sign in instead of showing endless placeholders", async () => {
    relayAccountApi.status.mockResolvedValue({
      signedIn: false,
      remembered: false,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: null,
    });
    renderPage();
    await waitFor(() => expect(relayAccountApi.status).toHaveBeenCalled());
    expect(await screen.findByText("登录后查看账户的用量")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();
    expect(usageApi.stats).not.toHaveBeenCalled();
    expect(usageApi.list).not.toHaveBeenCalled();
  });

  it("does not ask for a key that no longer exists", async () => {
    localStorage.setItem(
      "luchikey-usage-filters",
      JSON.stringify({ range: "7d", apiKeyId: 404 }),
    );
    renderPage();
    await screen.findByText("1,284");
    // 只按「全部 Key」查了一轮，没有按已经删掉的 404 号 Key 查
    for (const call of usageApi.stats.mock.calls) {
      expect(call[0]).toMatchObject({ apiKeyId: null });
    }
    await waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem("luchikey-usage-filters") ?? "{}"),
      ).toMatchObject({ apiKeyId: null }),
    );
  });

  it("does not filter by a group the account can no longer use", async () => {
    relayAccountApi.groups.mockResolvedValue([
      {
        id: 3,
        name: "Claude 标准",
        description: "",
        platform: "anthropic",
        rateMultiplier: 1,
        subscriptionType: "standard",
        claudeCodeOnly: false,
        allowMessagesDispatch: false,
      },
    ]);
    localStorage.setItem(
      "luchikey-usage-filters",
      JSON.stringify({ range: "7d", groupId: 99 }),
    );
    renderPage();
    await screen.findByText("1,284");
    // 等分组列表回来再查：没有按已经不能用的 99 号分组查
    for (const call of usageApi.stats.mock.calls) {
      expect(call[0]).toMatchObject({ groupId: null });
    }
    await waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem("luchikey-usage-filters") ?? "{}"),
      ).toMatchObject({ groupId: null }),
    );
  });

  it("remembers the period and asks the gateway again", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("1,284");
    await user.click(screen.getByRole("button", { name: "近 30 天" }));
    const span = spanFor("30d", new Date());
    await waitFor(() =>
      expect(usageApi.stats).toHaveBeenLastCalledWith(
        expect.objectContaining({
          startDate: span.startDate,
          endDate: span.endDate,
        }),
      ),
    );
    expect(
      JSON.parse(localStorage.getItem("luchikey-usage-filters") ?? "{}"),
    ).toMatchObject({ range: "30d" });
  });

  it("exports every page to a CSV through the save dialog", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("button", { name: /^claude-sonnet-4-5/ });
    await user.click(screen.getByRole("button", { name: "导出 CSV" }));
    await waitFor(() => expect(usageApi.saveCsv).toHaveBeenCalledTimes(1));
    const [name, content] = usageApi.saveCsv.mock.calls[0];
    const span = spanFor("7d", new Date());
    expect(name).toBe(`usage_${span.startDate}_to_${span.endDate}.csv`);
    expect(content.startsWith("\uFEFFTime,API Key Name,")).toBe(true);
    expect(content).toContain("claude-sonnet-4-5");
    // P1-10: 回退分页导出使用 export_by_id + export_before_id 稳定游标（从新到旧，无新增记录漂移）
    expect(usageApi.list).toHaveBeenCalledWith(
      expect.anything(),
      1,
      100,
      {
        by: "created_at",
        order: "desc",
      },
      {
        exportById: true,
        exportBeforeId: null,
      },
    );
    expect(toast.success).toHaveBeenCalledWith("已导出 2 条到 C:/x/usage.csv");
  });

  it("uses server-side exportCsv in a single request when supported", async () => {
    usageApi.exportCsv.mockResolvedValueOnce({
      saved: true,
      path: "C:/x/server-usage.csv",
      filename: "server-usage.csv",
    });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("button", { name: /^claude-sonnet-4-5/ });
    await user.click(screen.getByRole("button", { name: "导出 CSV" }));
    await waitFor(() => expect(usageApi.exportCsv).toHaveBeenCalledTimes(1));
    expect(usageApi.saveCsv).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(
      "已导出 CSV 到 C:/x/server-usage.csv",
    );
  });

  it("shows failed requests and their details when the site allows it", async () => {
    usageApi.publicSettings.mockResolvedValue({ errorRequestsVisible: true });
    usageApi.errors.mockResolvedValue({
      items: [
        {
          id: 77,
          createdAt: "2026-11-24T07:30:00Z",
          model: "gpt-5",
          endpoint: "/v1/responses",
          statusCode: 429,
          category: "rate_limit",
          platform: "openai",
          message: "Too many requests",
          keyName: "旧 Key",
          keyDeleted: true,
          groupName: null,
          clientIp: null,
          userAgent: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 50,
      pages: 1,
    });
    usageApi.errorDetail.mockResolvedValue({
      id: 77,
      createdAt: "2026-11-24T07:30:00Z",
      model: "gpt-5",
      endpoint: "/v1/responses",
      statusCode: 429,
      category: "rate_limit",
      platform: "openai",
      message: "Too many requests",
      keyName: "旧 Key",
      keyDeleted: true,
      groupName: null,
      clientIp: null,
      userAgent: null,
      requestId: "req-77",
      upstreamStatusCode: 429,
      errorBody: '{"error":"rate_limited"}',
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: /^错误请求/ }));
    expect(await screen.findByText("Too many requests")).toBeInTheDocument();
    expect(screen.getByText(/旧 Key（已删除）/)).toBeInTheDocument();
    await user.click(screen.getByText("Too many requests"));
    const dialog = await screen.findByRole("dialog", { name: "错误详情" });
    expect(
      await within(dialog).findByText(
        /触发了每分钟请求速率（RPM）或账号并发上限/,
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("req-77")).toBeInTheDocument();
    expect(
      within(dialog).getByText('{"error":"rate_limited"}'),
    ).toBeInTheDocument();
  });

  it("says so when more failed requests could not be loaded", async () => {
    usageApi.publicSettings.mockResolvedValue({ errorRequestsVisible: true });
    const item = (id: number) => ({
      id,
      createdAt: "2026-11-24T07:30:00Z",
      model: "gpt-5",
      endpoint: "/v1/responses",
      statusCode: 502,
      category: "transport_error",
      platform: "openai",
      message: `upstream reset ${id}`,
      keyName: "我的电脑",
      keyDeleted: false,
      groupName: null,
      clientIp: null,
      userAgent: null,
    });
    let listCalls = 0;
    usageApi.errors.mockImplementation(async (_q, _page, pageSize) => {
      if (pageSize === 1) {
        return { items: [], total: 2, page: 1, pageSize: 1, pages: 2 };
      }
      listCalls += 1;
      if (listCalls === 1) {
        return {
          items: [item(1)],
          total: 2,
          page: 1,
          pageSize: 1,
          pages: 2,
        };
      }
      throw new Error("network down");
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: /^错误请求/ }));
    expect(
      await screen.findByText(/上游连接被对端重置（HTTP\/2）/),
    ).toBeInTheDocument();
    // 新加的类别有中文名
    expect(screen.getByText(/gpt-5 · 连接中断/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "加载更多" }));
    expect(await screen.findByText(/错误请求没加载出来/)).toBeInTheDocument();
    // 已经显示的那条还在
    expect(
      screen.getByText(/上游连接被对端重置（HTTP\/2）/),
    ).toBeInTheDocument();
  });

  it("does not claim there were no failed requests when a refetch failed", async () => {
    usageApi.publicSettings.mockResolvedValue({ errorRequestsVisible: true });
    let listCalls = 0;
    usageApi.errors.mockImplementation(async (_q, _page, pageSize) => {
      if (pageSize === 1) {
        return { items: [], total: 0, page: 1, pageSize: 1, pages: 0 };
      }
      listCalls += 1;
      if (listCalls === 1) {
        return {
          items: [],
          total: 0,
          page: 1,
          pageSize: 50,
          pages: 0,
        };
      }
      throw new Error("network down");
    });
    const user = userEvent.setup();
    const client = renderPage();
    await user.click(await screen.findByRole("button", { name: "错误请求" }));
    expect(await screen.findByText("这段时间没有错误请求")).toBeInTheDocument();
    // 手上是一页空的，重取失败：说失败、给重试，不再说「没有错误请求」
    await client.invalidateQueries({
      queryKey: ["luchikey-relay", "account-usage", "errors"],
    });
    expect(await screen.findByText(/错误请求没加载出来/)).toBeInTheDocument();
    expect(screen.queryByText("这段时间没有错误请求")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  it("shows top-level tabs with error count badge and jumps to error requests", async () => {
    usageApi.publicSettings.mockResolvedValue({ errorRequestsVisible: true });
    usageApi.errors.mockResolvedValue({
      items: [],
      total: 12,
      page: 1,
      pageSize: 50,
      pages: 1,
    });
    const user = userEvent.setup();
    renderPage();

    const errorTab = await screen.findByRole("button", {
      name: "错误请求 12",
    });
    await user.click(errorTab);
    expect(await screen.findByText("这段时间没有错误请求")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "流量" }));
    expect(
      await screen.findByText(/统计已认证 API 请求的 HTTP\/SSE 正文读写量/),
    ).toBeInTheDocument();
  });

  it("shows dependency error and recovers via retry or clearing blocked filters", async () => {
    window.localStorage.setItem(
      "luchikey-usage-filters",
      JSON.stringify({ range: "7d", apiKeyId: 5 }),
    );
    relayAccountApi.keys.mockRejectedValueOnce(new Error("keys unavailable"));
    const user = userEvent.setup();
    renderPage();

    const alert = await screen.findByTestId("lk-usage-filter-deps-error");
    expect(alert).toHaveTextContent("API Key 列表没加载出来");
    expect(usageApi.stats).not.toHaveBeenCalled();

    // 重试恢复：keys 列表加载成功后自动触发下游用量查询
    relayAccountApi.keys.mockResolvedValueOnce([
      { id: 5, name: "我的电脑", groupId: 3 },
    ]);
    await user.click(within(alert).getByRole("button", { name: "重试" }));
    expect(await screen.findByText("1,284")).toBeInTheDocument();

    // 若再次保存了分组筛选且分组列表失败，可通过「清除筛选」直接恢复
    window.localStorage.setItem(
      "luchikey-usage-filters",
      JSON.stringify({ range: "7d", groupId: 3 }),
    );
    relayAccountApi.groups.mockRejectedValueOnce(
      new Error("groups unavailable"),
    );
    renderPage();
    const groupAlert = await screen.findByTestId("lk-usage-filter-deps-error");
    expect(groupAlert).toHaveTextContent("分组列表没加载出来");
    await user.click(
      within(groupAlert).getByRole("button", { name: "清除筛选" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByTestId("lk-usage-filter-deps-error"),
      ).not.toBeInTheDocument(),
    );
    expect(await screen.findAllByText("1,284")).not.toHaveLength(0);
  });

  it("retries ErrorRequestList load-more via fetchNextPage instead of refetching page 1", async () => {
    usageApi.publicSettings.mockResolvedValue({ errorRequestsVisible: true });
    const item = (id: number) => ({
      id,
      createdAt: "2026-11-24T07:30:00Z",
      model: `gpt-5-${id}`,
      endpoint: "/v1/responses",
      statusCode: 500,
      category: "upstream",
      platform: "openai",
      message: `err-${id}`,
      keyName: "主密钥",
      keyDeleted: false,
      groupName: null,
      clientIp: null,
      userAgent: null,
    });
    let page2Attempts = 0;
    usageApi.errors.mockImplementation(async (_q, page, pageSize) => {
      if (pageSize === 1) {
        return { items: [], total: 2, page: 1, pageSize: 1, pages: 2 };
      }
      if (page === 1) {
        return { items: [item(1)], total: 2, page: 1, pageSize: 1, pages: 2 };
      }
      page2Attempts += 1;
      if (page2Attempts === 1) {
        throw new Error("page 2 transient fail");
      }
      return { items: [item(2)], total: 2, page: 2, pageSize: 1, pages: 2 };
    });

    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: /^错误请求/ }));
    expect(await screen.findByText("err-1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "加载更多" }));
    expect(await screen.findByText(/错误请求没加载出来/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("err-2")).toBeInTheDocument();
    expect(page2Attempts).toBe(2);
  });

  it("hides logs-only filters on Errors tab and skips groups dependency gating", async () => {
    usageApi.publicSettings.mockResolvedValue({ errorRequestsVisible: true });
    usageApi.errors.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      pages: 1,
    });
    window.localStorage.setItem(
      "luchikey-usage-filters",
      JSON.stringify({ range: "7d", groupId: 3 }),
    );
    relayAccountApi.groups.mockRejectedValue(new Error("groups down"));

    const user = userEvent.setup();
    renderPage();

    // Logs tab IS gated by groups error and shows Model + More filters
    expect(
      await screen.findByTestId("lk-usage-filter-deps-error"),
    ).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "模型" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /更多筛选/ }),
    ).toBeInTheDocument();

    // Switching to Errors tab hides the 6 logs-only filters and loads errors without groups block
    await user.click(screen.getByRole("button", { name: "错误请求" }));
    expect(await screen.findByText("这段时间没有错误请求")).toBeInTheDocument();
    expect(screen.queryByTestId("lk-usage-filter-deps-error")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "模型" })).toBeNull();
    expect(screen.queryByRole("button", { name: /更多筛选/ })).toBeNull();
  });

  it("allows cancellation while a client export is still reading usage", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("button", { name: /^claude-sonnet-4-5/ });
    let finish!: () => void;
    usageApi.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              items: LOGS,
              total: 2,
              page: 1,
              pageSize: 100,
              pages: 1,
            });
        }),
    );
    await user.click(screen.getByRole("button", { name: "导出 CSV" }));
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    const cancel = await screen.findByRole("button", { name: "取消导出" });
    expect(cancel).toBeEnabled();
    await user.click(cancel);
    finish();
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("已取消导出"));
    expect(usageApi.saveCsv).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps server export alive across topTab switch with disabled Cancel, and respects native save results", async () => {
    usageApi.publicSettings.mockResolvedValue({ errorRequestsVisible: true });
    usageApi.errors.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      pages: 1,
    });

    let resolveExport!: (value: {
      saved: boolean;
      path: string;
      filename: string;
    }) => void;
    usageApi.exportCsv.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveExport = resolve;
        }),
    );

    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("button", { name: /^claude-sonnet-4-5/ });

    await user.click(screen.getByRole("button", { name: "导出 CSV" }));
    const cancelBtn = await screen.findByRole("button", { name: "取消导出" });
    expect(cancelBtn).toBeDisabled();

    // Switching topTab to Errors and Traffic must NOT abort or unmount active export
    await user.click(screen.getByRole("button", { name: "错误请求" }));
    expect(screen.getByRole("button", { name: "取消导出" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "流量" }));
    expect(screen.getByRole("button", { name: "取消导出" })).toBeDisabled();

    resolveExport({
      saved: true,
      path: "C:/x/kept-alive.csv",
      filename: "kept-alive.csv",
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "已导出 CSV 到 C:/x/kept-alive.csv",
      ),
    );
    expect(toast.info).not.toHaveBeenCalledWith("已取消导出");

    // Once saveCsv opens the native dialog, only that dialog can cancel.
    await user.click(screen.getByRole("button", { name: "明细" }));
    usageApi.exportCsv.mockRejectedValueOnce({
      kind: "notFound",
      status: 404,
      message: "Not Found",
    });
    let resolveSave!: (value: string | null) => void;
    usageApi.saveCsv.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );
    toast.success.mockClear();
    await user.click(screen.getByRole("button", { name: "导出 CSV" }));
    const clientCancelBtn = await screen.findByRole("button", {
      name: "取消导出",
    });
    await waitFor(() => expect(usageApi.saveCsv).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(clientCancelBtn).toBeDisabled());
    expect(screen.getByText("请在系统窗口中保存或取消")).toBeInTheDocument();
    await user.click(clientCancelBtn);
    resolveSave("C:/x/saved.csv");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "已导出 2 条到 C:/x/saved.csv",
      ),
    );
    expect(toast.info).not.toHaveBeenCalledWith("已取消导出");
  });

  it.each(["saved", "dismissed", "failed"])(
    "reports the native error-request CSV outcome: %s",
    async (outcome) => {
      usageApi.publicSettings.mockResolvedValue({ errorRequestsVisible: true });
      usageApi.errors.mockResolvedValue({
        items: [
          {
            id: 77,
            createdAt: "2026-11-24T07:30:00Z",
            model: "gpt-5",
            endpoint: "/v1/responses",
            statusCode: 429,
            category: "rate_limit",
            platform: "openai",
            message: "Too many requests",
            keyName: "Key",
          },
        ],
        total: 1,
        page: 1,
        pageSize: 50,
        pages: 1,
      });
      let resolveSave!: (value: string | null) => void;
      let rejectSave!: (reason: Error) => void;
      usageApi.saveCsv.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            resolveSave = resolve;
            rejectSave = reject;
          }),
      );
      const user = userEvent.setup();
      renderPage();
      await user.click(
        await screen.findByRole("button", { name: /^错误请求/ }),
      );
      await user.click(
        await screen.findByRole("button", { name: "导出报错 CSV" }),
      );
      await waitFor(() => expect(usageApi.saveCsv).toHaveBeenCalledTimes(1));
      const cancel = screen.getByRole("button", { name: "取消导出" });
      expect(cancel).toBeDisabled();
      await user.click(cancel);
      if (outcome === "failed") rejectSave(new Error("read only"));
      else resolveSave(outcome === "saved" ? "C:/x/errors.csv" : null);
      await screen.findByRole("button", { name: "导出报错 CSV" });
      expect(usageApi.saveCsv).toHaveBeenCalledTimes(1);
      expect(toast.info).not.toHaveBeenCalledWith("已取消导出");
      if (outcome === "saved") {
        expect(toast.success).toHaveBeenCalledWith(
          "已导出 1 条到 C:/x/errors.csv",
        );
      } else {
        expect(toast.success).not.toHaveBeenCalled();
      }
      if (outcome === "failed") {
        expect(toast.error).toHaveBeenCalledWith("文件没保存成功：read only");
      } else {
        expect(toast.error).not.toHaveBeenCalled();
      }
    },
  );

  it("refreshes dashboard RPM/TPM and traffic-keys and resets traffic paging on top Refresh", async () => {
    trafficApi.report.mockImplementation(async (q) => ({
      uploadBytes: 1024,
      downloadBytes: 2048,
      totalBytes: 3072,
      requests: 1,
      items: [
        {
          eventId: q.cursor ? "evt-2" : "evt-1",
          apiKeyId: 5,
          requestId: "req-1",
          endpoint: "/v1/messages",
          method: "POST",
          startedAt: "2026-12-01T10:00:00Z",
          uploadBytes: 1024,
          downloadBytes: 2048,
          statusCode: 200,
          outcome: "completed",
          requestComplete: true,
        },
      ],
      trend: [],
      hasMore: !q.cursor,
      nextCursor: q.cursor ? null : "cur-2",
      period: "month",
      start: "2026-11-30T16:00:00Z",
      end: "2026-12-31T16:00:00Z",
      timezone: "Asia/Shanghai",
      recordedSince: null,
    }));

    const user = userEvent.setup();
    renderPage();
    await screen.findByText("1,284");
    const initialDashCalls = relayAccountApi.dashboard.mock.calls.length;

    await user.click(screen.getByRole("button", { name: "流量" }));
    await screen.findByText("第 1 页");
    const initialTrafficKeyCalls = trafficApi.keys.mock.calls.length;

    await user.click(screen.getByRole("button", { name: "下一页" }));
    expect(await screen.findByText("第 2 页")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => {
      expect(screen.getByText("第 1 页")).toBeInTheDocument();
      expect(trafficApi.keys.mock.calls.length).toBeGreaterThan(
        initialTrafficKeyCalls,
      );
    });

    // Returning to Logs tab refetches invalidated dashboard (RPM/TPM) query
    await user.click(screen.getByRole("button", { name: "明细" }));
    await waitFor(() => {
      expect(relayAccountApi.dashboard.mock.calls.length).toBeGreaterThan(
        initialDashCalls,
      );
    });
  });

  it("preserves saved billingType until subscriptions loads and refreshes rangeAnchor on post-mount sign-in", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const mountTime = new Date("2026-12-20T10:00:00.000Z");
      vi.setSystemTime(mountTime);

      window.localStorage.setItem(
        "luchikey-usage-filters",
        JSON.stringify({ range: "24h", billingType: 1 }),
      );
      usageApi.publicSettings.mockResolvedValue({
        errorRequestsVisible: false,
        subscriptionEnabled: false,
      });

      // Mount while signed out first
      const signedOut = {
        signedIn: false,
        remembered: false,
        twoFactorPending: false,
        host: "sub2api.luchikey.com",
        user: null,
      };
      relayAccountApi.status.mockResolvedValue(signedOut);
      account.status = signedOut;

      const client = createTestQueryClient();
      const { rerender } = render(
        <QueryClientProvider client={client}>
          <AccountUsagePage switcher={<span>switch</span>} />
        </QueryClientProvider>,
      );
      expect(
        await screen.findByText("登录后查看账户的用量"),
      ).toBeInTheDocument();
      // Saved billingType must NOT be wiped while signed out / before subscriptions loads
      expect(
        JSON.parse(
          window.localStorage.getItem("luchikey-usage-filters") ?? "{}",
        ),
      ).toMatchObject({ billingType: 1 });

      // Advance wall clock by 2 hours before signing in post-mount
      const signInTime = new Date("2026-12-20T12:00:00.000Z");
      vi.setSystemTime(signInTime);

      const signedIn = {
        signedIn: true,
        remembered: true,
        twoFactorPending: false,
        host: "sub2api.luchikey.com",
        user: { id: 2, email: "u2@example.com", username: "" },
      };
      relayAccountApi.status.mockResolvedValue(signedIn);
      account.status = signedIn;
      await client.invalidateQueries({
        queryKey: ["luchikey-relay", "status"],
      });
      rerender(
        <QueryClientProvider client={client}>
          <AccountUsagePage switcher={<span>switch</span>} />
        </QueryClientProvider>,
      );

      expect(await screen.findByText("1,284")).toBeInTheDocument();
      // rangeAnchor must advance to signInTime (12:00Z, not stale 10:00Z)
      await waitFor(() =>
        expect(usageApi.stats).toHaveBeenLastCalledWith(
          expect.objectContaining({
            endDate: signInTime.toISOString(),
            billingType: 1,
          }),
        ),
      );
      // Saved billingType preserved while subscriptions has not loaded
      expect(
        JSON.parse(
          window.localStorage.getItem("luchikey-usage-filters") ?? "{}",
        ),
      ).toMatchObject({ billingType: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("remounts ErrorRequestList on account switch so open error dialog does not leak", async () => {
    usageApi.publicSettings.mockResolvedValue({ errorRequestsVisible: true });
    usageApi.errors.mockResolvedValue({
      items: [
        {
          id: 77,
          createdAt: "2026-11-24T07:30:00Z",
          model: "gpt-5",
          endpoint: "/v1/responses",
          statusCode: 502,
          category: "upstream",
          platform: "openai",
          message: "upstream boom",
          keyName: "main",
          keyDeleted: false,
          groupName: null,
          clientIp: null,
          userAgent: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 50,
      pages: 1,
    });
    usageApi.errorDetail.mockResolvedValue({
      id: 77,
      createdAt: "2026-11-24T07:30:00Z",
      model: "gpt-5",
      endpoint: "/v1/responses",
      statusCode: 502,
      category: "upstream",
      platform: "openai",
      message: "upstream boom",
      keyName: "main",
      keyDeleted: false,
      groupName: null,
      clientIp: null,
      userAgent: null,
      requestId: "req-77",
      upstreamStatusCode: 502,
      errorBody: "",
    });

    const user = userEvent.setup();
    const client = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <AccountUsagePage switcher={<span>switch</span>} />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: /^错误请求/ }));
    await user.click(await screen.findByText("upstream boom"));
    expect(
      await screen.findByRole("dialog", { name: "错误详情" }),
    ).toBeInTheDocument();

    // Switch account (user id 1 -> 2): ErrorRequestList remounts and dialog closes
    const nextUser = {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 2, email: "other@example.com", username: "" },
    };
    relayAccountApi.status.mockResolvedValue(nextUser);
    account.status = nextUser;
    await client.invalidateQueries({ queryKey: ["luchikey-relay", "status"] });
    rerender(
      <QueryClientProvider client={client}>
        <AccountUsagePage switcher={<span>switch</span>} />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "错误详情" })).toBeNull(),
    );
  });
});
