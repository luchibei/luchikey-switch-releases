import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { NotifyEmail, Profile } from "@/lib/api/relayProfile";
import { useProfile } from "@/components/luchikey/account/accountQueries";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../../utils/testQueryClient";

const profileApi = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
const notifyEmailApi = vi.hoisted(() => ({
  sendCode: vi.fn(),
  verify: vi.fn(),
  toggle: vi.fn(),
  remove: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
  notifyEmailApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { BalanceNotifySection } from "@/components/luchikey/accountPage/BalanceNotifySection";

const ALERTS: NotifyEmail = {
  email: "alerts@example.com",
  disabled: false,
  verified: true,
};
const WORK: NotifyEmail = {
  email: "work@example.com",
  disabled: false,
  verified: true,
};

function profile(
  extraEmails: NotifyEmail[] = [],
  rest: Partial<Profile> = {},
): Profile {
  return {
    id: 1,
    email: "user@example.com",
    username: "",
    role: "user",
    status: "active",
    balance: 12,
    concurrency: 5,
    createdAt: null,
    avatarUrl: null,
    balanceNotify: {
      enabled: true,
      thresholdType: "fixed",
      threshold: null,
      extraEmails,
    },
    totalRecharged: 200,
    emailBound: true,
    thirdParty: { linuxdo: false, oidc: false, wechat: false, dingtalk: false },
    ...rest,
  };
}

/** 和账号页一样：资料从缓存取，改了缓存这一节跟着变 */
function Harness() {
  const data = useProfile().data;
  return data ? <BalanceNotifySection profile={data} /> : null;
}

function renderSection(initial: Profile) {
  const client = createTestQueryClient();
  client.setQueryData(relayQueryKeys.profile, initial);
  profileApi.get.mockResolvedValue(initial);
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );
  return client;
}

/** 缓存里的全部数据（验证码、密码这类秘密不能出现在这里） */
function cachedText(client: ReturnType<typeof createTestQueryClient>) {
  return JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data),
  );
}

function relayError(reason: string) {
  return { kind: "invalidRequest", reason, status: 400, message: reason };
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
  usageApi.publicSettings.mockReset().mockResolvedValue({
    balanceLowNotifyEnabled: true,
    balanceLowNotifyThreshold: 5,
    passkeyEnabled: false,
  });
  profileApi.get.mockReset();
  profileApi.update.mockReset();
  notifyEmailApi.sendCode.mockReset().mockResolvedValue(undefined);
  notifyEmailApi.verify.mockReset();
  notifyEmailApi.toggle.mockReset();
  notifyEmailApi.remove.mockReset();
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("BalanceNotifySection: adding an email", () => {
  it("adds an email only after its code is verified", async () => {
    const user = userEvent.setup();
    notifyEmailApi.verify.mockResolvedValue(profile([ALERTS]));
    const client = renderSection(profile());

    await user.click(await screen.findByRole("button", { name: "添加邮箱" }));
    const email = screen.getByLabelText("新邮箱");
    expect(email).toHaveFocus();
    expect(
      screen.getByText(
        "加了通知邮箱以后，提醒只发到列表里的邮箱；登录邮箱也想收的话，把它也加进来",
      ),
    ).toBeInTheDocument();
    const send = screen.getByRole("button", { name: "发送验证码" });
    expect(send).toBeDisabled();

    await user.type(email, "alerts@example.com");
    expect(send).toBeEnabled();
    await user.click(send);

    await waitFor(() =>
      expect(notifyEmailApi.sendCode).toHaveBeenCalledWith(
        "alerts@example.com",
      ),
    );
    const code = await screen.findByLabelText("邮箱验证码");
    await waitFor(() => expect(code).toHaveFocus());
    expect(
      screen.getByText("验证码已发到 alerts@example.com，15 分钟内有效"),
    ).toBeInTheDocument();
    // 验证码是发给这个邮箱的：先锁住
    expect(email).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: /秒后重发/ })).toBeDisabled();
    // 验证成功前什么都不存
    expect(notifyEmailApi.verify).not.toHaveBeenCalled();

    // 输满 6 位自动验证
    await user.type(code, "123456");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("已添加 alerts@example.com"),
    );
    expect(notifyEmailApi.verify).toHaveBeenCalledTimes(1);
    expect(notifyEmailApi.verify).toHaveBeenCalledWith(
      "alerts@example.com",
      "123456",
    );
    await waitFor(() => expect(screen.queryByLabelText("新邮箱")).toBeNull());
    const list = await screen.findByRole("list", { name: "收提醒的邮箱" });
    expect(within(list).getByText("alerts@example.com")).toBeInTheDocument();
    expect(within(list).getByText("已验证")).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "给 alerts@example.com 发提醒" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByText("提醒只发到下面已验证、开着的邮箱"),
    ).toBeInTheDocument();
    // 验证码只在表单的状态里，不进缓存
    expect(cachedText(client)).not.toContain("123456");
  });

  it("refuses an address that is already in the list, whatever the case", async () => {
    const user = userEvent.setup();
    renderSection(profile([ALERTS]));

    await user.click(await screen.findByRole("button", { name: "添加邮箱" }));
    await user.type(screen.getByLabelText("新邮箱"), "Alerts@Example.COM");

    expect(screen.getByText("这个邮箱已经在列表里了")).toBeInTheDocument();
    expect(screen.getByLabelText("新邮箱")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.getByRole("button", { name: "发送验证码" })).toBeDisabled();
    expect(notifyEmailApi.sendCode).not.toHaveBeenCalled();
  });

  it("says a wrong code and verifies the next one", async () => {
    const user = userEvent.setup();
    notifyEmailApi.verify
      .mockRejectedValueOnce(relayError("INVALID_VERIFY_CODE"))
      .mockResolvedValueOnce(profile([WORK]));
    renderSection(profile());

    await user.click(await screen.findByRole("button", { name: "添加邮箱" }));
    await user.type(screen.getByLabelText("新邮箱"), "work@example.com");
    await user.click(screen.getByRole("button", { name: "发送验证码" }));
    const code = await screen.findByLabelText("邮箱验证码");
    await user.type(code, "000000");

    expect(await screen.findByText("验证码不对或已过期")).toBeInTheDocument();
    expect(code).toHaveValue("");
    expect(code).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("新邮箱")).toBeInTheDocument();
    expect(account.reportError).toHaveBeenCalled();

    await user.type(code, "654321");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("已添加 work@example.com"),
    );
    expect(notifyEmailApi.verify).toHaveBeenLastCalledWith(
      "work@example.com",
      "654321",
    );
  });

  it("explains a refused code request", async () => {
    const user = userEvent.setup();
    const limited = {
      kind: "rateLimited",
      reason: "NOTIFY_CODE_USER_RATE_LIMIT",
      status: 429,
      message: "too many codes",
    };
    notifyEmailApi.sendCode.mockRejectedValue(limited);
    renderSection(profile());

    await user.click(await screen.findByRole("button", { name: "添加邮箱" }));
    await user.type(screen.getByLabelText("新邮箱"), "work@example.com");
    await user.click(screen.getByRole("button", { name: "发送验证码" }));

    expect(
      await screen.findByText(
        "验证码发得太多了（10 分钟内最多 5 次），请稍后再试",
      ),
    ).toBeInTheDocument();
    expect(account.reportError).toHaveBeenCalledWith(limited);
    // 没发出去：不出验证码框；限流时按钮倒计时，不能连点
    expect(screen.queryByLabelText("邮箱验证码")).toBeNull();
    expect(screen.getByRole("button", { name: /秒后重发/ })).toBeDisabled();
  });

  it("verifies an address that is in the list but not verified", async () => {
    const user = userEvent.setup();
    const pending: NotifyEmail = {
      email: "old@example.com",
      disabled: false,
      verified: false,
    };
    notifyEmailApi.verify.mockResolvedValue(
      profile([{ ...pending, verified: true }]),
    );
    renderSection(profile([pending]));

    const list = await screen.findByRole("list", { name: "收提醒的邮箱" });
    expect(within(list).getByText("未验证")).toBeInTheDocument();
    expect(
      screen.queryByRole("switch", { name: /old@example\.com/ }),
    ).toBeNull();
    expect(within(list).getByText("验证以后才会收到提醒")).toBeInTheDocument();

    await user.click(within(list).getByRole("button", { name: "发送验证码" }));
    await waitFor(() =>
      expect(notifyEmailApi.sendCode).toHaveBeenCalledWith("old@example.com"),
    );
    await user.type(await screen.findByLabelText("邮箱验证码"), "112233");

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("old@example.com 验证好了"),
    );
    expect(notifyEmailApi.verify).toHaveBeenCalledWith(
      "old@example.com",
      "112233",
    );
    expect(await within(list).findByText("已验证")).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "给 old@example.com 发提醒" }),
    ).toBeInTheDocument();
  });
});
