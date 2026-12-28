import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { PROFILE, SIGNED_IN, SIGNED_OUT } from "./accountBasicsFixtures";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
}));
const profileApi = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
const securityRecordsApi = vi.hoisted(() => ({ summary: vi.fn() }));
const qqBotApi = vi.hoisted(() => ({ binding: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const fetchAutoCredit = vi.hoisted(() => vi.fn());
const actions = vi.hoisted(() => ({
  openLogin: vi.fn(),
  reportError: vi.fn(),
  endSession: vi.fn(),
}));
// 每个用例换一份（登录了没有）：useRelayAccount 读的是 current
const account = vi.hoisted(() => ({
  current: { signedIn: true, loading: false } as Record<string, unknown>,
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
vi.mock("@/lib/api/relaySecurityRecords", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relaySecurityRecords")>()),
  securityRecordsApi,
}));
vi.mock("@/lib/api/relayQqBot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayQqBot")>()),
  qqBotApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayBilling", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayBilling")>()),
  fetchAutoCredit,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account.current,
  useRelayAccountActions: () => account.current,
  useRelayErrorReporter: () =>
    (() => account.current)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));
// 别的任务做的几块：这里只看页面有没有把它们放上去
vi.mock("@/components/luchikey/accountPage/ContactSupportCard", () => ({
  ContactSupportCard: () => <div data-testid="contact-support" />,
}));
vi.mock("@/components/luchikey/accountPage/TwoFactorRow", () => ({
  TwoFactorRow: () => <div data-testid="two-factor-row" />,
}));
vi.mock("@/components/luchikey/accountPage/PasskeysRow", () => ({
  PasskeysRow: () => <div data-testid="passkeys-row" />,
}));
vi.mock("@/components/luchikey/accountPage/BalanceNotifySection", () => ({
  BalanceNotifySection: () => <div data-testid="balance-notify" />,
}));
vi.mock("@/components/luchikey/accountPage/QqBotSection", () => ({
  QqBotSection: () => <div data-testid="qq-bot" />,
}));
vi.mock("@/components/luchikey/accountPage/SecurityRecordsSection", () => ({
  SecurityRecordsSection: () => <div data-testid="security-records" />,
}));
vi.mock("@/components/luchikey/accountPage/mcp/McpSection", () => ({
  McpSection: () => <div data-testid="mcp-section" />,
}));

import { AccountPage } from "@/components/luchikey/accountPage/AccountPage";

const OTHER_SECTIONS = [
  "contact-support",
  "two-factor-row",
  "passkeys-row",
  "balance-notify",
  "qq-bot",
  "security-records",
  "mcp-section",
];

/** 网关回了认不出的内容：不是暂时的错误，查询不自动重试 */
const badResponse = {
  kind: "unexpectedResponse",
  status: 200,
  message: "unexpected body",
};

function setAccountState(signedIn: boolean) {
  account.current = { ...actions, signedIn, loading: false };
  relayAccountApi.status.mockResolvedValue(signedIn ? SIGNED_IN : SIGNED_OUT);
}

function renderPage() {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <AccountPage />
    </QueryClientProvider>,
  );
  return client;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset();
  relayAccountApi.dashboard.mockReset().mockResolvedValue({
    availableBalance: 10,
    balance: 10,
    activeTemporaryBalance: 0,
  });
  usageApi.publicSettings.mockReset().mockResolvedValue({ mcpEnabled: false });
  profileApi.get.mockReset().mockResolvedValue(PROFILE);
  profileApi.update.mockReset();
  securityRecordsApi.summary.mockReset().mockResolvedValue({
    enabled: false,
    observeOnly: false,
    policy: "",
    threshold: 0,
    restricted: false,
    states: [],
  });
  qqBotApi.binding.mockReset().mockResolvedValue({
    enabled: false,
    binding: null,
  });
  fetchAutoCredit.mockReset().mockResolvedValue({
    enabled: false,
    outstanding: 0,
    entries: [],
    hasMore: false,
    nextBeforeId: null,
  });
  actions.openLogin.mockReset();
  actions.reportError.mockReset();
  actions.endSession.mockReset().mockResolvedValue(undefined);
  setAccountState(true);
});

describe("AccountPage", () => {
  it("asks to sign in when signed out", async () => {
    const user = userEvent.setup();
    setAccountState(false);
    renderPage();

    expect(
      screen.getByText("登录后可以在这里改资料、密码、登录邮箱和两步验证。"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "刷新" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(actions.openLogin).toHaveBeenCalledTimes(1);
    expect(profileApi.get).not.toHaveBeenCalled();
  });

  it("says it is loading until the profile arrives", async () => {
    profileApi.get.mockReturnValue(new Promise(() => undefined));
    renderPage();

    expect(await screen.findByText("正在读取账号资料…")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "个人资料" })).toBeNull();
  });

  it("says why the profile did not load and tries again", async () => {
    const user = userEvent.setup();
    profileApi.get
      .mockRejectedValueOnce(badResponse)
      .mockResolvedValue(PROFILE);
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "没读到账号资料：LuchiKey 返回了无法识别的内容，请更新到最新版本",
    );
    expect(screen.queryByRole("heading", { name: "个人资料" })).toBeNull();

    await user.click(within(alert).getByRole("button", { name: "重试" }));
    expect(
      await screen.findByRole("heading", { name: "个人资料" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/没读到账号资料/)).toBeNull();
  });

  it("shows every section once the profile is loaded, and refreshes it", async () => {
    const user = userEvent.setup();
    renderPage();

    expect(
      await screen.findByRole("heading", { name: "个人资料" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "账号与安全" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "登录与安全" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "退出所有设备" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("用户名")).toHaveValue("小明");
    expect(
      screen.getByRole("button", { name: "修改密码" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "更换登录邮箱" }),
    ).toBeInTheDocument();
    for (const id of OTHER_SECTIONS) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
    expect(screen.queryByText("正在读取账号资料…")).toBeNull();

    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(profileApi.get).toHaveBeenCalledTimes(2));
  });

  it("shows a top restricted warning banner when request access is restricted", async () => {
    securityRecordsApi.summary.mockResolvedValue({
      enabled: true,
      observeOnly: false,
      policy: "session",
      threshold: 5,
      restricted: true,
      states: [],
    });
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("请求受限");
    expect(
      within(alert).getByRole("button", { name: "查看安全记录" }),
    ).toBeInTheDocument();
  });

  it("shows a stale profile alert while keeping cached sections when refresh fails", async () => {
    const user = userEvent.setup();
    profileApi.get
      .mockResolvedValueOnce(PROFILE)
      .mockRejectedValueOnce(badResponse)
      .mockResolvedValueOnce(PROFILE);
    renderPage();

    await screen.findByRole("heading", { name: "个人资料" });
    await user.click(screen.getByRole("button", { name: "刷新" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/暂时连不上 LuchiKey，显示的是 .+ 的数据/);
    expect(
      screen.getByRole("heading", { name: "个人资料" }),
    ).toBeInTheDocument();
    await user.click(within(alert).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("surfaces auto-credit card with outstanding balance and expandable history when enabled (P2-3)", async () => {
    const user = userEvent.setup();
    fetchAutoCredit.mockResolvedValue({
      enabled: true,
      outstanding: 3.5,
      entries: [
        {
          id: 91,
          amount: 3.5,
          status: "pending",
          createdAt: "2026-12-20T08:00:00Z",
          settledAt: null,
        },
      ],
      hasMore: false,
      nextBeforeId: null,
    });
    renderPage();

    const card = await screen.findByTestId("lk-account-auto-credit");
    expect(card).toHaveTextContent("自动信用额度");
    expect(card).toHaveTextContent("已启用自动抵扣");
    expect(card).toHaveTextContent("当前待抵扣 $3.50");

    await user.click(within(card).getByRole("button", { name: "查看记录" }));
    const list = within(card).getByTestId("lk-account-auto-credit-list");
    expect(list).toHaveTextContent("$3.50");
    expect(list).toHaveTextContent("待抵扣");
  });

  it("remounts account-scoped sections when switching profile ids", async () => {
    const client = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <AccountPage />
      </QueryClientProvider>,
    );
    const firstSection = await screen.findByTestId("two-factor-row");

    profileApi.get.mockResolvedValueOnce({ ...PROFILE, id: 999 });
    await client.invalidateQueries({ queryKey: ["luchikey-relay", "profile"] });
    rerender(
      <QueryClientProvider client={client}>
        <AccountPage />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      const nextSection = screen.getByTestId("two-factor-row");
      expect(nextSection).not.toBe(firstSection);
    });
  });
});
