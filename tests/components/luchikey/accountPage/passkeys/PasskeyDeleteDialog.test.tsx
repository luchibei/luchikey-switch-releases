import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { Passkey } from "@/lib/api/relayPasskeys";
import type { Profile } from "@/lib/api/relayProfile";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../../utils/testQueryClient";

const passkeysApi = vi.hoisted(() => ({
  list: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  captcha: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const authApi = vi.hoisted(() => ({ forgotPassword: vi.fn() }));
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
vi.mock("@/lib/api/relayAuthPublic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAuthPublic")>()),
  authApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { PasskeysRow } from "@/components/luchikey/accountPage/PasskeysRow";

const PASSWORD = "correct horse battery";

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

const PROFILE: Profile = {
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
};

function relayError(reason: string, kind = "invalidRequest", status = 400) {
  return { kind, reason, status, message: reason };
}

function renderRow() {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <PasskeysRow profile={PROFILE} />
    </QueryClientProvider>,
  );
  return client;
}

/** 点「删除」，等对话框出来 */
async function openDelete(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
): Promise<HTMLElement> {
  await user.click(
    await screen.findByRole("button", { name: `删除「${name}」` }),
  );
  return screen.findByRole("dialog", { name: "删除通行密钥" });
}

/** 缓存里的全部数据（密码不能出现在这里） */
function cachedText(client: ReturnType<typeof createTestQueryClient>) {
  return JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data),
  );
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
  });
  passkeysApi.list.mockReset().mockResolvedValue([MAC, YUBIKEY]);
  passkeysApi.rename.mockReset();
  passkeysApi.remove.mockReset();
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("PasskeyDeleteDialog", () => {
  it("deletes a passkey after the current password", async () => {
    const user = userEvent.setup();
    passkeysApi.remove.mockResolvedValue(undefined);
    const client = renderRow();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    const dialog = await openDelete(user, "YubiKey");
    expect(dialog).toHaveTextContent(
      "删除「YubiKey」后，就不能再用它登录网页了",
    );
    const password = within(dialog).getByLabelText("当前密码");
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveAttribute("autocomplete", "current-password");

    // 空着点删除：先在本地拦住，不发请求
    await user.click(within(dialog).getByRole("button", { name: "删除" }));
    expect(within(dialog).getByText("请输入当前密码")).toBeInTheDocument();
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(passkeysApi.remove).not.toHaveBeenCalled();

    passkeysApi.list.mockResolvedValue([MAC]);
    await user.type(password, PASSWORD);
    expect(within(dialog).queryByText("请输入当前密码")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "删除" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("已删除通行密钥「YubiKey」"),
    );
    expect(passkeysApi.remove).toHaveBeenCalledWith(9, PASSWORD);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.passkeys,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.queryByText("YubiKey")).toBeNull());
    expect(screen.getByText("MacBook 触控 ID")).toBeInTheDocument();
    // 密码只在表单的状态里：不进缓存、不进提示
    expect(cachedText(client)).not.toContain(PASSWORD);
    expect(JSON.stringify(toast.success.mock.calls)).not.toContain(PASSWORD);
  });

  it("keeps the dialog open and says so when the password is wrong", async () => {
    const user = userEvent.setup();
    const wrong = relayError("PASSWORD_INCORRECT");
    passkeysApi.remove.mockRejectedValue(wrong);
    renderRow();

    const dialog = await openDelete(user, "YubiKey");
    const password = within(dialog).getByLabelText("当前密码");
    await user.type(password, "wrong password");
    await user.click(within(dialog).getByRole("button", { name: "删除" }));

    const error = await within(dialog).findByText("密码不对");
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAttribute("aria-describedby", error.id);
    expect(password).toHaveFocus();
    expect(account.reportError).toHaveBeenCalledWith(wrong);
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "删除通行密钥" })).toBe(dialog);
    // 删除按钮又能点了（请求已经回来）
    expect(within(dialog).getByRole("button", { name: "删除" })).toBeEnabled();
  });

  it("reloads the list and closes when the passkey is already gone", async () => {
    const user = userEvent.setup();
    passkeysApi.remove.mockRejectedValue(
      relayError("PASSKEY_NOT_FOUND", "notFound", 404),
    );
    renderRow();
    await screen.findByText("YubiKey");
    // 在别处已经删掉了
    passkeysApi.list.mockResolvedValue([MAC]);

    const dialog = await openDelete(user, "YubiKey");
    await user.type(within(dialog).getByLabelText("当前密码"), PASSWORD);
    await user.click(within(dialog).getByRole("button", { name: "删除" }));

    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith(
        "找不到这个通行密钥，可能已经被删除了",
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.queryByText("YubiKey")).toBeNull());
    expect(passkeysApi.list.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("explains any other failure inside the dialog", async () => {
    const user = userEvent.setup();
    passkeysApi.remove.mockRejectedValue({
      kind: "network",
      message: "connection reset",
    });
    renderRow();

    const dialog = await openDelete(user, "MacBook 触控 ID");
    await user.type(within(dialog).getByLabelText("当前密码"), PASSWORD);
    await user.click(within(dialog).getByRole("button", { name: "删除" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "没删除：连不上 LuchiKey，请检查网络或代理设置",
    );
    expect(screen.getByRole("dialog", { name: "删除通行密钥" })).toBe(dialog);
  });

  it("closes without deleting when cancelled, and forgets the password", async () => {
    const user = userEvent.setup();
    renderRow();

    const dialog = await openDelete(user, "YubiKey");
    await user.type(within(dialog).getByLabelText("当前密码"), PASSWORD);
    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(passkeysApi.remove).not.toHaveBeenCalled();

    // 再打开：密码框是空的
    const again = await openDelete(user, "YubiKey");
    expect(within(again).getByLabelText("当前密码")).toHaveValue("");
  });

  it("shows forgot/reset password hatch with inline captcha in PasskeyDeleteDialog and hides when passwordResetEnabled is false (P1-5)", async () => {
    const user = userEvent.setup();
    authApi.forgotPassword.mockReset().mockResolvedValue(undefined);
    relayAccountApi.captcha.mockResolvedValue({
      captchaId: "cap-pk",
      imageDataUrl: "data:image/png;base64,AAAA",
      expiresIn: 120,
    });
    usageApi.publicSettings.mockResolvedValue({
      passkeyEnabled: true,
      passwordResetEnabled: true,
      externalCaptcha: false,
    });
    const firstClient = createTestQueryClient();
    const first = render(
      <QueryClientProvider client={firstClient}>
        <PasskeysRow profile={PROFILE} />
      </QueryClientProvider>,
    );
    const dialog = await openDelete(user, "YubiKey");
    const hatch = within(dialog).getByTestId("lk-forgot-password-hatch");
    await user.click(
      within(hatch).getByRole("button", { name: "发送重设密码邮件" }),
    );
    const captchaBlock = await within(hatch).findByTestId(
      "lk-forgot-password-captcha",
    );
    const submitBtn = within(captchaBlock).getByRole("button", {
      name: "发送重设密码邮件",
    });
    await waitFor(() => expect(submitBtn).not.toBeDisabled());
    await user.type(within(captchaBlock).getByLabelText("验证码"), "Ef56");
    await user.click(submitBtn);
    await waitFor(() =>
      expect(authApi.forgotPassword).toHaveBeenCalledWith("user@example.com", {
        captchaId: "cap-pk",
        captchaAnswer: "Ef56",
      }),
    );
    first.unmount();

    // Hidden when passwordResetEnabled is false
    usageApi.publicSettings.mockResolvedValue({
      passkeyEnabled: true,
      passwordResetEnabled: false,
      externalCaptcha: false,
    });
    renderRow();
    const dialog2 = await openDelete(user, "YubiKey");
    await waitFor(() =>
      expect(
        within(dialog2).queryByTestId("lk-forgot-password-hatch"),
      ).toBeNull(),
    );
  });
});
