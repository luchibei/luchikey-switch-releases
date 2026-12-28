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

describe("BalanceNotifySection: who gets the alert", () => {
  it("says alerts go to the sign-in email while the list is empty", async () => {
    renderSection(profile());

    expect(
      await screen.findByText("提醒会发到登录邮箱 user@example.com"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("已添加 0 个通知邮箱，最多 3 个"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "收提醒的邮箱" })).toBeNull();
    // 退订按邮箱记在站点上，应用里看不到：在这一节的最后说一声
    expect(screen.getByText(/退订记在站点上、按邮箱算/)).toBeInTheDocument();
  });

  it("warns that no alert can arrive without a sign-in email", async () => {
    renderSection(
      profile([], {
        emailBound: false,
        email: "linuxdo-42@linuxdo.connect.invalid",
      }),
    );

    expect(
      await screen.findByText(
        "账号还没有登录邮箱，现在收不到提醒：先加一个通知邮箱",
      ),
    ).toBeInTheDocument();
    // 第三方登录的占位邮箱不当成收件人说
    expect(screen.queryByText(/linuxdo\.connect\.invalid/)).toBeNull();
  });

  it("warns when no address in the list is verified and switched on", async () => {
    renderSection(profile([{ ...ALERTS, disabled: true }]));

    expect(
      await screen.findByText("下面没有已验证、开着的邮箱，现在收不到提醒"),
    ).toBeInTheDocument();
  });

  it("stops offering to add at three addresses", async () => {
    renderSection(
      profile([
        ALERTS,
        WORK,
        { email: "third@example.com", disabled: false, verified: true },
      ]),
    );

    expect(await screen.findByText("最多 3 个通知邮箱")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "添加邮箱" })).toBeNull();
    expect(
      screen.getByText("已添加 3 个通知邮箱，最多 3 个"),
    ).toBeInTheDocument();
  });
});

describe("BalanceNotifySection: managing emails", () => {
  it("pauses a verified email with its switch", async () => {
    const user = userEvent.setup();
    notifyEmailApi.toggle.mockResolvedValue(
      profile([{ ...ALERTS, disabled: true }, WORK]),
    );
    renderSection(profile([ALERTS, WORK]));

    const toggle = await screen.findByRole("switch", {
      name: "给 alerts@example.com 发提醒",
    });
    await user.click(toggle);

    await waitFor(() =>
      expect(notifyEmailApi.toggle).toHaveBeenCalledWith(
        "alerts@example.com",
        true,
      ),
    );
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByRole("switch", { name: "给 work@example.com 发提醒" }),
    ).toHaveAttribute("aria-checked", "true");
  });

  it("puts an email's switch back when the gateway refuses", async () => {
    const user = userEvent.setup();
    notifyEmailApi.toggle.mockRejectedValue({
      kind: "network",
      message: "connection reset",
    });
    renderSection(profile([ALERTS]));

    const toggle = await screen.findByRole("switch", {
      name: "给 alerts@example.com 发提醒",
    });
    await user.click(toggle);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "没改成：连不上 LuchiKey，请检查网络或代理设置",
      ),
    );
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
  });

  it("removes an email only after confirming", async () => {
    const user = userEvent.setup();
    notifyEmailApi.remove.mockResolvedValue(profile([WORK]));
    renderSection(profile([ALERTS, WORK]));

    await user.click(
      await screen.findByRole("button", { name: "移除 alerts@example.com" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "移除通知邮箱",
    });
    expect(confirm).toHaveTextContent(
      "以后不再给 alerts@example.com 发余额提醒。想加回来要重新验证。",
    );
    expect(notifyEmailApi.remove).not.toHaveBeenCalled();

    await user.click(within(confirm).getByRole("button", { name: "移除" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("已移除 alerts@example.com"),
    );
    expect(notifyEmailApi.remove).toHaveBeenCalledWith("alerts@example.com");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "移除通知邮箱" })).toBeNull(),
    );
    const list = screen.getByRole("list", { name: "收提醒的邮箱" });
    expect(within(list).queryByText("alerts@example.com")).toBeNull();
    expect(within(list).getByText("work@example.com")).toBeInTheDocument();
  });

  it("keeps the email when the confirmation is declined", async () => {
    const user = userEvent.setup();
    renderSection(profile([ALERTS]));

    await user.click(
      await screen.findByRole("button", { name: "移除 alerts@example.com" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "移除通知邮箱",
    });
    await user.click(within(confirm).getByRole("button", { name: "先不移除" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "移除通知邮箱" })).toBeNull(),
    );
    expect(notifyEmailApi.remove).not.toHaveBeenCalled();
    expect(screen.getByText("alerts@example.com")).toBeInTheDocument();
  });

  it("reloads the list when the email was already removed elsewhere", async () => {
    const user = userEvent.setup();
    notifyEmailApi.remove.mockRejectedValue(relayError("EMAIL_NOT_FOUND"));
    renderSection(profile([ALERTS]));
    // 网页上已经删掉了：重新查到的列表是空的
    profileApi.get.mockResolvedValue(profile([]));

    await user.click(
      await screen.findByRole("button", { name: "移除 alerts@example.com" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "移除通知邮箱",
    });
    await user.click(within(confirm).getByRole("button", { name: "移除" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "没移除：列表里没有这个邮箱，可能已经被移除了",
      ),
    );
    await waitFor(() => expect(profileApi.get).toHaveBeenCalled());
    expect(
      await screen.findByText("提醒会发到登录邮箱 user@example.com"),
    ).toBeInTheDocument();
  });
});
