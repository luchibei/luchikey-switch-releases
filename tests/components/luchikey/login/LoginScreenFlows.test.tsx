import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { GatewaySettings } from "@/lib/api/relayUsage";
import {
  AGREEMENT,
  RESET_TOKEN,
  SIGNED_OUT,
  gatewaySettings,
  relayError,
  resetLink,
  signedInAs,
} from "./authFixtures";

/*
 * 登录页上注册、找回密码、重设密码在应用里的流程，和应用自己退出后回到登录页的说明。
 * 用真的 RelayAccountProvider：登录成功、说明、邮箱预填都走真的状态。
 */

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  loginAgreement: vi.fn(),
  captcha: vi.fn(),
  login: vi.fn(),
  loginTwoFactor: vi.fn(),
  logout: vi.fn(),
  dashboard: vi.fn(),
  register: vi.fn(),
  resetPassword: vi.fn(),
}));
const relayConsoleApi = vi.hoisted(() => ({
  open: vi.fn(),
  clearData: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const authApi = vi.hoisted(() => ({
  sendVerifyCode: vi.fn(),
  forgotPassword: vi.fn(),
  validateInvitation: vi.fn(),
  validatePromo: vi.fn(),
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
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  relayConsoleApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
// 解析重设链接用真的
vi.mock("@/lib/api/relayAuthPublic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAuthPublic")>()),
  authApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import {
  RelayAccountProvider,
  useRelayAccount,
} from "@/components/luchikey/account/RelayAccountProvider";
import { LoginOverlay } from "@/components/luchikey/account/LoginOverlay";
import { isSiteLinkHost, parseResetLink } from "@/lib/api/relayAuthPublic";

type User = ReturnType<typeof userEvent.setup>;

function renderGate(extra: ReactNode = null) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RelayAccountProvider>
        <div>main-ui</div>
        {extra}
        <LoginOverlay />
      </RelayAccountProvider>
    </QueryClientProvider>,
  );
}

/** 账号页里改了密码：网关已经作废了登录，应用回到登录页并说明原因 */
function EndSessionButton() {
  const { endSession } = useRelayAccount();
  return (
    <button
      type="button"
      onClick={() =>
        void endSession({ kind: "passwordChanged", email: "user@example.com" })
      }
    >
      end-session
    </button>
  );
}

const heading = (name: string) => screen.findByRole("heading", { name });

async function register(user: User, email: string) {
  await user.click(await screen.findByRole("button", { name: "注册账号" }));
  await heading("注册账号");
  await user.type(screen.getByLabelText("邮箱"), email);
  await user.type(screen.getByLabelText("密码"), "secret1");
  await user.type(screen.getByLabelText("确认密码"), "secret1");
  await waitFor(() => expect(relayAccountApi.captcha).toHaveBeenCalled());
  await user.type(await screen.findByLabelText("验证码"), "ab12");
  await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
  await user.click(screen.getByRole("button", { name: "注册并登录" }));
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  // 同意过这一版协议：勾选框自动勾上
  localStorage.setItem("luchikey-login-agreement", "r1");
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_OUT);
  relayAccountApi.loginAgreement.mockReset().mockResolvedValue(AGREEMENT);
  relayAccountApi.captcha.mockReset().mockResolvedValue({
    captchaId: "cap_1",
    imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    expiresIn: 300,
  });
  relayAccountApi.login.mockReset();
  relayAccountApi.register.mockReset();
  relayAccountApi.resetPassword.mockReset();
  relayConsoleApi.open.mockReset().mockResolvedValue(undefined);
  relayConsoleApi.clearData.mockReset().mockResolvedValue(undefined);
  usageApi.publicSettings.mockReset().mockResolvedValue(gatewaySettings());
  authApi.forgotPassword.mockReset();
  toast.success.mockReset();
});

describe("LoginScreen views", () => {
  it("opens register and forgot password in the console window when the site needs a captcha the app cannot show", async () => {
    const user = userEvent.setup();
    usageApi.publicSettings.mockResolvedValue(
      gatewaySettings({ externalCaptcha: true }),
    );
    renderGate();

    await user.click(await screen.findByRole("button", { name: "注册账号" }));
    await waitFor(() =>
      expect(relayConsoleApi.open).toHaveBeenCalledWith(
        "/register",
        expect.any(String),
      ),
    );
    await user.click(screen.getByRole("button", { name: "忘记密码" }));
    await waitFor(() =>
      expect(relayConsoleApi.open).toHaveBeenCalledWith(
        "/forgot-password",
        expect.any(String),
      ),
    );
    expect(screen.queryByRole("heading", { name: "注册账号" })).toBeNull();
  });

  it("does sign-up and password reset in the app when the site allows it, carrying the email along", async () => {
    const user = userEvent.setup();
    renderGate();
    await user.type(await screen.findByLabelText("邮箱"), "user@example.com");

    await user.click(screen.getByRole("button", { name: "忘记密码" }));
    await heading("找回密码");
    expect(screen.getByLabelText("邮箱")).toHaveValue("user@example.com");
    expect(screen.getByLabelText("邮箱")).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "返回登录" }));
    await heading("登录 LuchiKey");
    // 邮箱填好了：光标直接在密码框
    expect(screen.getByLabelText("邮箱")).toHaveValue("user@example.com");
    expect(screen.getByLabelText("密码")).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "注册账号" }));
    await heading("注册账号");
    expect(screen.getByLabelText("邮箱")).toHaveValue("user@example.com");
    expect(screen.getByLabelText("邮箱")).toHaveFocus();
    expect(relayConsoleApi.open).not.toHaveBeenCalled();
  });

  it("waits for the site settings when 注册账号 is clicked before they arrive", async () => {
    const user = userEvent.setup();
    let deliver: (settings: GatewaySettings) => void = () => undefined;
    usageApi.publicSettings.mockReturnValue(
      new Promise<GatewaySettings>((resolve) => {
        deliver = resolve;
      }),
    );
    renderGate();

    const entry = await screen.findByRole("button", { name: "注册账号" });
    await user.click(entry);
    await waitFor(() => expect(entry).toHaveAttribute("aria-busy", "true"));

    await act(async () => deliver(gatewaySettings()));
    expect(await heading("注册账号")).toBeInTheDocument();
    expect(relayConsoleApi.open).not.toHaveBeenCalled();
  });

  it("explains that password reset is closed instead of opening it", async () => {
    const user = userEvent.setup();
    usageApi.publicSettings.mockResolvedValue(
      gatewaySettings({ passwordResetEnabled: false }),
    );
    relayAccountApi.login.mockRejectedValue(
      relayError("invalidCredentials", "INVALID_CREDENTIALS", { status: 401 }),
    );
    renderGate();

    await user.click(await screen.findByRole("button", { name: "忘记密码" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "站点没开放找回密码，请联系客服",
    );
    expect(relayConsoleApi.open).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "登录 LuchiKey" })).toBeTruthy();

    // 密码连错两次：提醒里也只说联系客服，不再给「忘记密码」
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
    await user.type(screen.getByLabelText("邮箱"), "user@example.com");
    for (const answer of ["ab12", "cd34"]) {
      await user.type(screen.getByLabelText("密码"), "pw");
      await user.type(screen.getByLabelText("验证码"), answer);
      await user.click(screen.getByRole("button", { name: "登录" }));
      await screen.findByRole("alert");
    }
    expect(
      await screen.findByText(
        "密码多次输错会被暂时锁定。站点没开放找回密码，请联系客服。",
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "忘记密码" })).toHaveLength(1);
  });

  it("signs in right after registering", async () => {
    const user = userEvent.setup();
    relayAccountApi.register.mockResolvedValue({
      status: "signedIn",
      account: signedInAs("new@example.com"),
    });
    renderGate();
    await register(user, "new@example.com");

    await waitFor(() =>
      expect(relayAccountApi.register).toHaveBeenCalledWith({
        email: "new@example.com",
        password: "secret1",
        verifyCode: null,
        invitationCode: null,
        promoCode: null,
        affCode: null,
        captchaId: "cap_1",
        captchaAnswer: "ab12",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("luchikey-login-screen")).toBeNull(),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "注册成功，已登录 new@example.com",
      expect.anything(),
    );
  });

  it("goes to sign-in with the email filled in when the email is already registered", async () => {
    const user = userEvent.setup();
    relayAccountApi.register.mockRejectedValue(
      relayError("conflict", "EMAIL_EXISTS", { status: 409 }),
    );
    renderGate();
    await register(user, "taken@example.com");

    const email = screen.getByLabelText("邮箱");
    await waitFor(() =>
      expect(email).toHaveAccessibleDescription(
        "这个邮箱已经注册过了，直接登录就行；忘了密码可以找回",
      ),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "去登录" }));
    await heading("登录 LuchiKey");
    expect(screen.getByLabelText("邮箱")).toHaveValue("taken@example.com");
    expect(screen.getByLabelText("密码")).toHaveFocus();
  });

  it("says why the app signed itself out and fills in the email", async () => {
    const user = userEvent.setup();
    relayAccountApi.status.mockResolvedValueOnce(
      signedInAs("user@example.com"),
    );
    renderGate(<EndSessionButton />);
    await waitFor(() =>
      expect(screen.queryByTestId("luchikey-login-loading")).toBeNull(),
    );

    await user.click(screen.getByRole("button", { name: "end-session" }));
    const loginScreen = await screen.findByTestId("luchikey-login-screen");
    const notice = within(loginScreen).getByRole("status");
    expect(notice).toHaveTextContent("密码已修改，请用新密码重新登录");
    expect(within(loginScreen).getByLabelText("邮箱")).toHaveValue(
      "user@example.com",
    );
    await waitFor(() =>
      expect(within(loginScreen).getByLabelText("密码")).toHaveFocus(),
    );

    await user.click(within(notice).getByRole("button", { name: "关闭提示" }));
    await waitFor(() =>
      expect(within(loginScreen).queryByRole("status")).toBeNull(),
    );
    // 关掉的按钮带着焦点没了：焦点交给表单第一格
    expect(within(loginScreen).getByLabelText("邮箱")).toHaveFocus();
  });

  it("resets the password from a pasted link and comes back to sign-in with a notice", async () => {
    const user = userEvent.setup();
    relayAccountApi.resetPassword.mockResolvedValue({ signedOut: false });
    renderGate();

    await user.click(await screen.findByRole("button", { name: "忘记密码" }));
    await user.click(
      await screen.findByRole("button", { name: "已经收到重设邮件了？" }),
    );
    await heading("重设密码");
    await user.click(screen.getByLabelText("粘贴邮件里的重设链接"));
    await user.paste(resetLink());
    expect(await screen.findByLabelText("账号邮箱")).toHaveValue(
      "user@example.com",
    );
    await user.type(screen.getByLabelText("新密码"), "newpass1");
    await user.type(screen.getByLabelText("确认新密码"), "newpass1");
    await user.click(screen.getByRole("button", { name: "重设密码" }));

    await waitFor(() =>
      expect(relayAccountApi.resetPassword).toHaveBeenCalledWith({
        email: "user@example.com",
        token: RESET_TOKEN,
        newPassword: "newpass1",
      }),
    );
    await heading("登录 LuchiKey");
    expect(screen.getByRole("status")).toHaveTextContent(
      "密码已重设，请用新密码登录",
    );
    expect(screen.getByLabelText("邮箱")).toHaveValue("user@example.com");
    expect(screen.getByLabelText("密码")).toHaveFocus();
  });

  it("returns to sign-in when pressing Escape from a secondary view", async () => {
    const user = userEvent.setup();
    renderGate();

    await user.click(await screen.findByRole("button", { name: "忘记密码" }));
    await heading("找回密码");
    await user.keyboard("{Escape}");
    await heading("登录 LuchiKey");
  });

  it("keeps the Register form intact when pressing Escape while a nested dialog (e.g. Agreement) is open", async () => {
    const user = userEvent.setup();
    renderGate();

    await user.click(await screen.findByRole("button", { name: "注册账号" }));
    await heading("注册账号");
    await user.type(screen.getByLabelText("邮箱"), "keep@example.com");

    const portalDialog = document.createElement("div");
    portalDialog.setAttribute("role", "dialog");
    const innerBtn = document.createElement("button");
    innerBtn.textContent = "close-nested";
    portalDialog.appendChild(innerBtn);
    document.body.appendChild(portalDialog);
    try {
      innerBtn.focus();
      await user.keyboard("{Escape}");
      expect(
        screen.getByRole("heading", { name: "注册账号" }),
      ).toBeInTheDocument();
      expect(screen.getByLabelText("邮箱")).toHaveValue("keep@example.com");
    } finally {
      portalDialog.remove();
    }
  });

  it("accepts luchikeyai.com and luchikey.org official domains in site links and reset links", () => {
    expect(
      isSiteLinkHost(new URL("https://sub2api.luchikeyai.com"), undefined),
    ).toBe(true);
    expect(
      isSiteLinkHost(new URL("https://sub2api.luchikey.org"), undefined),
    ).toBe(true);
    expect(
      parseResetLink(
        `https://sub2api.luchikeyai.com/reset-password?email=u%40x.io&token=${RESET_TOKEN}`,
      ),
    ).toEqual({ email: "u@x.io", token: RESET_TOKEN });
    expect(
      parseResetLink(
        `https://sub2api.luchikey.org/reset-password?email=u%40x.io&token=${RESET_TOKEN}`,
      ),
    ).toEqual({ email: "u@x.io", token: RESET_TOKEN });
  });
});
