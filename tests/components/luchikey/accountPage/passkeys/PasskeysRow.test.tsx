import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { Passkey } from "@/lib/api/relayPasskeys";
import type { Profile } from "@/lib/api/relayProfile";
import { formatDate } from "@/lib/luchikey/format";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../../utils/testQueryClient";

const passkeysApi = vi.hoisted(() => ({
  list: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const openRelayConsoleExternal = vi.hoisted(() => vi.fn());
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayPasskeys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPasskeys")>()),
  passkeysApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayStudio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayStudio")>()),
  openRelayConsoleExternal,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { PasskeysRow } from "@/components/luchikey/accountPage/PasskeysRow";

const PROFILE_URL = "https://luchikeyai.com/profile";

const MAC: Passkey = {
  id: 7,
  name: "MacBook 触控 ID",
  createdAt: "2026-11-01T08:00:00Z",
  lastUsedAt: "2026-11-20T09:30:00Z",
  synced: true,
};
const YUBIKEY: Passkey = {
  id: 9,
  name: "YubiKey",
  createdAt: "2026-10-02T08:00:00Z",
  lastUsedAt: null,
  synced: false,
};

function profile(rest: Partial<Profile> = {}): Profile {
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
      extraEmails: [],
    },
    totalRecharged: 0,
    emailBound: true,
    thirdParty: { linuxdo: false, oidc: false, wechat: false, dingtalk: false },
    ...rest,
  };
}

function renderRow(rest: Partial<Profile> = {}) {
  const client = createTestQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <PasskeysRow profile={profile(rest)} />
    </QueryClientProvider>,
  );
  return { client, ...view };
}

/** 等列表出来，返回某一把所在的那一行 */
async function findItem(name: string): Promise<HTMLElement> {
  const list = await screen.findByRole("list", { name: "通行密钥" });
  const item = within(list).getByText(name).closest("li");
  if (!item) throw new Error(`no item for ${name}`);
  return item;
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
    passkeyEnabled: true,
    balanceLowNotifyEnabled: false,
    balanceLowNotifyThreshold: 0,
  });
  passkeysApi.list.mockReset().mockResolvedValue([MAC, YUBIKEY]);
  passkeysApi.rename.mockReset().mockResolvedValue(undefined);
  passkeysApi.remove.mockReset();
  openRelayConsoleExternal
    .mockReset()
    .mockResolvedValue({ outcome: "signedIn", fallbackKind: null });
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("PasskeysRow", () => {
  it("renders nothing when the site has passkeys off", async () => {
    usageApi.publicSettings.mockResolvedValue({ passkeyEnabled: false });
    const { client, container } = renderRow();

    await waitFor(() =>
      expect(client.getQueryData(relayQueryKeys.publicSettings)).toBeDefined(),
    );
    expect(container).toBeEmptyDOMElement();
    expect(passkeysApi.list).not.toHaveBeenCalled();
  });

  it("renders nothing when the gateway says passkeys are not set up", async () => {
    passkeysApi.list.mockRejectedValue({
      kind: "forbidden",
      reason: "PASSKEY_DISABLED",
      status: 403,
      message: "passkey disabled",
    });
    const { client, container } = renderRow();

    await waitFor(() =>
      expect(client.getQueryState(relayQueryKeys.passkeys)?.status).toBe(
        "error",
      ),
    );
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(screen.queryByText(/没读到通行密钥/)).toBeNull();
  });

  it("lists the passkeys with their dates and the synced badge", async () => {
    renderRow();

    const mac = await findItem("MacBook 触控 ID");
    expect(mac).toHaveTextContent(
      `${formatDate(MAC.createdAt ?? "", "zh")} 添加 · 上次使用 ${formatDate(
        MAC.lastUsedAt ?? "",
        "zh",
      )}`,
    );
    expect(within(mac).getByText("已同步")).toBeInTheDocument();
    const yubikey = await findItem("YubiKey");
    expect(yubikey).toHaveTextContent("还没用过");
    expect(within(yubikey).queryByText("已同步")).toBeNull();
    expect(screen.getByText("已添加 2 个")).toBeInTheDocument();
    // 用通行密钥登录在网页上；应用里用邮箱和密码
    expect(screen.getByText(/用通行密钥登录都在网页上做/)).toHaveTextContent(
      "在本应用里用邮箱和密码登录",
    );
  });

  it("says when there is no passkey yet", async () => {
    passkeysApi.list.mockResolvedValue([]);
    renderRow();

    expect(await screen.findByText("还没有通行密钥")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "通行密钥" })).toBeNull();
  });

  it("opens the console's profile page in the browser via SSO to add one (P1-5)", async () => {
    const user = userEvent.setup();
    renderRow();

    await user.click(
      await screen.findByRole("button", { name: "在网页上添加" }),
    );
    await waitFor(() =>
      expect(openRelayConsoleExternal).toHaveBeenCalledWith("/profile"),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "已在系统浏览器打开个人资料页，正在自动登录",
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows fallback feedback when SSO falls back to plain console URL (P1-5)", async () => {
    const user = userEvent.setup();
    openRelayConsoleExternal.mockResolvedValueOnce({
      outcome: "plain",
      fallbackKind: "network",
    });
    renderRow();

    await user.click(
      await screen.findByRole("button", { name: "在网页上添加" }),
    );
    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith(
        "暂未完成免密登录，已直接打开网页个人资料页，请登录后添加通行密钥",
      ),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("gives the address when the browser does not open", async () => {
    const user = userEvent.setup();
    openRelayConsoleExternal.mockRejectedValue(new Error("no browser"));
    renderRow();

    await user.click(
      await screen.findByRole("button", { name: "在网页上添加" }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        `打不开浏览器，请手动访问 ${PROFILE_URL}`,
      ),
    );
  });

  it("renames a passkey inline with Enter", async () => {
    const user = userEvent.setup();
    renderRow();
    await findItem("YubiKey");
    // 改完再取：网关回的是新名字
    passkeysApi.list.mockResolvedValue([MAC, { ...YUBIKEY, name: "备用钥匙" }]);

    await user.click(screen.getByRole("button", { name: "给「YubiKey」改名" }));
    const input = screen.getByLabelText("通行密钥的名字");
    expect(input).toHaveValue("YubiKey");
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("maxlength", "100");

    await user.clear(input);
    await user.type(input, "  备用钥匙  {Enter}");

    await waitFor(() =>
      expect(passkeysApi.rename).toHaveBeenCalledWith(9, "备用钥匙"),
    );
    expect(await findItem("备用钥匙")).toBeInTheDocument();
    expect(screen.queryByLabelText("通行密钥的名字")).toBeNull();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "给「备用钥匙」改名" }),
      ).toHaveFocus(),
    );
    expect(passkeysApi.rename).toHaveBeenCalledTimes(1);
  });

  it("will not save an empty name, and Esc leaves the name as it was", async () => {
    const user = userEvent.setup();
    renderRow();
    await findItem("YubiKey");

    await user.click(screen.getByRole("button", { name: "给「YubiKey」改名" }));
    const input = screen.getByLabelText("通行密钥的名字");
    await user.clear(input);
    await user.keyboard("{Enter}");

    const error = await screen.findByText("名字不能为空");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", error.id);
    expect(passkeysApi.rename).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    expect(screen.queryByLabelText("通行密钥的名字")).toBeNull();
    expect(await findItem("YubiKey")).toBeInTheDocument();
    expect(passkeysApi.rename).not.toHaveBeenCalled();
  });

  it("reloads the list when the passkey to rename is already gone", async () => {
    const user = userEvent.setup();
    passkeysApi.rename.mockRejectedValue({
      kind: "notFound",
      reason: "PASSKEY_NOT_FOUND",
      status: 404,
      message: "passkey not found",
    });
    renderRow();
    await findItem("YubiKey");
    passkeysApi.list.mockResolvedValue([MAC]);

    await user.click(screen.getByRole("button", { name: "给「YubiKey」改名" }));
    await user.type(screen.getByLabelText("通行密钥的名字"), "2{Enter}");

    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith(
        "找不到这个通行密钥，可能已经被删除了",
      ),
    );
    await waitFor(() => expect(screen.queryByText(/YubiKey/)).toBeNull());
    expect(passkeysApi.list.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("explains a failed rename and keeps the editor open", async () => {
    const user = userEvent.setup();
    const offline = { kind: "network", message: "connection reset" };
    passkeysApi.rename.mockRejectedValue(offline);
    renderRow();
    await findItem("YubiKey");

    await user.click(screen.getByRole("button", { name: "给「YubiKey」改名" }));
    const input = screen.getByLabelText("通行密钥的名字");
    await user.clear(input);
    await user.type(input, "备用{Enter}");

    const error = await screen.findByText(
      "没改成：连不上 LuchiKey，请检查网络或代理设置",
    );
    expect(input).toHaveValue("备用");
    expect(input).toHaveAttribute("aria-describedby", error.id);
    expect(account.reportError).toHaveBeenCalledWith(offline);
  });

  it("cannot delete without a sign-in email and says why", async () => {
    renderRow({ emailBound: false });

    const yubikey = await findItem("YubiKey");
    expect(
      within(yubikey).getByRole("button", { name: "删除「YubiKey」" }),
    ).toBeDisabled();
    expect(
      screen.getByText(
        "账号还没有登录邮箱和密码，添加、删除通行密钥都要验证密码：请先绑定登录邮箱。",
      ),
    ).toBeInTheDocument();
    // 改名不要密码，照样能改
    expect(
      within(yubikey).getByRole("button", { name: "给「YubiKey」改名" }),
    ).toBeEnabled();
  });
});
