import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  loginAgreement: vi.fn(),
  captcha: vi.fn(),
  login: vi.fn(),
  loginTwoFactor: vi.fn(),
  logout: vi.fn(),
  dashboard: vi.fn(),
}));
const relayConsoleApi = vi.hoisted(() => ({
  open: vi.fn(),
  clearData: vi.fn(),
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
vi.mock("@/lib/toast", () => ({ toast }));

import { RelayAccountProvider } from "@/components/luchikey/account/RelayAccountProvider";
import { AfterLogin } from "@/components/luchikey/account/AfterLogin";
import { LoginOverlay } from "@/components/luchikey/account/LoginOverlay";

const signedOut = {
  signedIn: false,
  user: null,
  remembered: false,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
};
const signedIn = {
  ...signedOut,
  signedIn: true,
  remembered: true,
  user: { id: 42, email: "user@example.com", username: "lk" },
};

function renderGate() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RelayAccountProvider>
        <div>main-ui</div>
        <LoginOverlay />
        <AfterLogin>
          <div>first-run-notice</div>
        </AfterLogin>
      </RelayAccountProvider>
    </QueryClientProvider>,
  );
}

async function fillForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("邮箱"), "user@example.com");
  await user.type(screen.getByLabelText("密码"), "pw");
  await user.type(screen.getByLabelText("验证码"), "ab12");
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  relayAccountApi.status.mockReset().mockResolvedValue(signedOut);
  relayAccountApi.loginAgreement.mockReset().mockResolvedValue({
    enabled: true,
    mode: "checkbox",
    revision: "r1",
    updatedAt: "2026-03-31",
    documents: [{ id: "terms", title: "服务条款", contentMd: "条款正文" }],
  });
  relayAccountApi.captcha.mockReset().mockResolvedValue({
    captchaId: "cap_1",
    imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    expiresIn: 300,
  });
  relayAccountApi.login.mockReset();
  relayAccountApi.loginTwoFactor.mockReset();
  relayConsoleApi.open.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("LoginScreen", () => {
  it("shows the login screen on first start and needs the agreement", async () => {
    const user = userEvent.setup();
    renderGate();
    expect(await screen.findByTestId("luchikey-login-screen")).toBeTruthy();
    // 首次启动的说明弹窗不挡在登录页上面
    expect(screen.queryByText("first-run-notice")).toBeNull();

    await fillForm(user);
    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "请先阅读并勾选同意协议",
    );
    expect(relayAccountApi.login).not.toHaveBeenCalled();
  });

  it("signs in with the captcha and remembers the agreement", async () => {
    const user = userEvent.setup();
    relayAccountApi.login.mockResolvedValue({
      status: "signedIn",
      account: signedIn,
    });
    renderGate();
    await fillForm(user);
    await user.click(await screen.findByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "登录" }));

    await waitFor(() =>
      expect(relayAccountApi.login).toHaveBeenCalledWith({
        email: "user@example.com",
        password: "pw",
        captchaId: "cap_1",
        captchaAnswer: "ab12",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("luchikey-login-screen")).toBeNull(),
    );
    expect(localStorage.getItem("luchikey-login-agreement")).toBe("r1");
    expect(toast.success).toHaveBeenCalled();
  });

  it("gets a new captcha after a failed attempt", async () => {
    const user = userEvent.setup();
    relayAccountApi.login.mockRejectedValue({
      kind: "invalidCredentials",
      reason: "INVALID_CREDENTIALS",
      status: 401,
      message: "invalid email or password",
    });
    localStorage.setItem("luchikey-login-agreement", "r1");
    renderGate();
    await fillForm(user);
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
    await user.click(screen.getByRole("button", { name: "登录" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "邮箱或密码不对",
    );
    await waitFor(() =>
      expect(relayAccountApi.captcha).toHaveBeenCalledTimes(2),
    );
    expect(screen.getByLabelText("验证码")).toHaveValue("");
  });

  it("asks for the two-factor code and finishes on six digits", async () => {
    const user = userEvent.setup();
    relayAccountApi.login.mockResolvedValue({
      status: "twoFactorRequired",
      emailMasked: "u***@example.com",
    });
    relayAccountApi.loginTwoFactor.mockResolvedValue({
      status: "signedIn",
      account: signedIn,
    });
    localStorage.setItem("luchikey-login-agreement", "r1");
    renderGate();
    await fillForm(user);
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
    await user.click(screen.getByRole("button", { name: "登录" }));

    const code = await screen.findByLabelText("6 位验证码");
    await user.type(code, "123456");
    await waitFor(() =>
      expect(relayAccountApi.loginTwoFactor).toHaveBeenCalledWith("123456"),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("luchikey-login-screen")).toBeNull(),
    );
  });

  it("can be skipped and stays skipped", async () => {
    const user = userEvent.setup();
    renderGate();
    await user.click(
      await screen.findByRole("button", { name: "先不登录，只用本地切换" }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("luchikey-login-screen")).toBeNull(),
    );
    expect(localStorage.getItem("luchikey-login-skipped")).toBe("1");
    // 登录页关掉之后才出现
    expect(screen.getByText("first-run-notice")).toBeTruthy();
  });

  it("does not show the login screen to a remembered account", async () => {
    relayAccountApi.status.mockResolvedValue(signedIn);
    renderGate();
    await waitFor(() =>
      expect(screen.queryByTestId("luchikey-login-loading")).toBeNull(),
    );
    expect(screen.queryByTestId("luchikey-login-screen")).toBeNull();
    expect(screen.getByText("main-ui")).toBeTruthy();
  });
});
