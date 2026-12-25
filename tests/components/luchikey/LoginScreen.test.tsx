import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  AGREEMENT,
  SIGNED_OUT,
  gatewaySettings,
  relayError,
  signedInAs,
} from "./login/authFixtures";

// 注册、找回密码、重设密码在应用里的流程见 login/LoginScreenFlows.test.tsx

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
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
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
// 登录页要看网关的公开设置：注册、找回密码在应用里做还是开网页
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { RelayAccountProvider } from "@/components/luchikey/account/RelayAccountProvider";
import { AfterLogin } from "@/components/luchikey/account/AfterLogin";
import { LoginOverlay } from "@/components/luchikey/account/LoginOverlay";
import { WindowControlsContext } from "@/components/shell/AppPageHeader";

const signedIn = signedInAs("user@example.com");
const WRONG_PASSWORD = relayError("invalidCredentials", "INVALID_CREDENTIALS", {
  status: 401,
});

/** windowControls：应用内画的窗口按钮（Windows 上由外壳给），默认没有 */
function renderGate(windowControls: ReactNode = null) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <WindowControlsContext.Provider value={windowControls}>
        <RelayAccountProvider>
          <div>main-ui</div>
          <LoginOverlay />
          <AfterLogin>
            <div>first-run-notice</div>
          </AfterLogin>
        </RelayAccountProvider>
      </WindowControlsContext.Provider>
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
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_OUT);
  relayAccountApi.loginAgreement.mockReset().mockResolvedValue(AGREEMENT);
  relayAccountApi.captcha.mockReset().mockResolvedValue({
    captchaId: "cap_1",
    imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    expiresIn: 300,
  });
  relayAccountApi.login.mockReset();
  relayAccountApi.loginTwoFactor.mockReset();
  relayConsoleApi.open.mockReset().mockResolvedValue(undefined);
  relayConsoleApi.clearData.mockReset().mockResolvedValue(undefined);
  usageApi.publicSettings.mockReset().mockResolvedValue(gatewaySettings());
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
    expect(toast.success).toHaveBeenCalledWith(
      "已登录 user@example.com",
      expect.anything(),
    );
  });

  it("shows the captcha at its own size with nothing on top of it", async () => {
    renderGate();
    const image = await screen.findByAltText("验证码");
    expect(image).toHaveAttribute("width", "180");
    expect(image).toHaveAttribute("height", "52");
    expect(image.className).not.toContain("object-cover");
    // 以前右下角的刷新小圆钮盖住了最后一个字符
    expect(image.parentElement?.children).toHaveLength(1);
  });

  it("accepts spaces and full-width letters in the captcha", async () => {
    const user = userEvent.setup();
    relayAccountApi.login.mockRejectedValue(WRONG_PASSWORD);
    localStorage.setItem("luchikey-login-agreement", "r1");
    renderGate();
    await fillForm(user);
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
    const answer = screen.getByLabelText("验证码");
    await user.clear(answer);
    await user.type(answer, " Ａb 1２ ");
    await user.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() =>
      expect(relayAccountApi.login).toHaveBeenCalledWith(
        expect.objectContaining({ captchaAnswer: "Ab12" }),
      ),
    );
  });

  it("gets a new captcha after a failed attempt", async () => {
    const user = userEvent.setup();
    relayAccountApi.login.mockRejectedValue(WRONG_PASSWORD);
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

    const code = await screen.findByLabelText("6 位动态码");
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

  it("shows the brand card, the selling points and the captcha image", async () => {
    renderGate();
    const loginScreen = await screen.findByTestId("luchikey-login-screen");

    // 品牌区的大会员卡写口号，不放假余额
    const card = within(loginScreen).getByRole("group", { name: "会员卡" });
    expect(card).toHaveTextContent("余额、Key、切换，一个客户端搞定");
    expect(card).not.toHaveTextContent("$");
    for (const point of [
      "查看余额、充值、兑换，不用打开网页",
      "新建 API Key，一键用于 Claude Desktop、Claude Code、Codex、Gemini CLI",
      "中转站和官方账号随时切换，本地会话照常可用",
    ]) {
      expect(within(loginScreen).getByText(point)).toBeTruthy();
    }
    // 冒烟脚本按 img[alt="验证码"] 等验证码出来
    expect(await within(loginScreen).findByAltText("验证码")).toBeTruthy();
  });

  it("puts the window buttons in its own title bar, sized like the main window's", async () => {
    renderGate(<button type="button">window-close</button>);
    const loginScreen = await screen.findByTestId("luchikey-login-screen");

    const close = within(loginScreen).getByRole("button", {
      name: "window-close",
    });
    // 和主界面标题条同一个标记（按钮 44×36）：登录后登录页撤掉，窗口按钮原地不动
    expect(close.parentElement).toHaveAttribute(
      "data-window-controls",
      "strip",
    );
    // 自绘窗口按钮时没有系统标题栏，标题条要能拖动窗口
    expect(close.parentElement?.parentElement).toHaveAttribute(
      "data-tauri-drag-region",
    );
  });

  it("opens register and forgot password in the console window when the site settings did not load", async () => {
    const user = userEvent.setup();
    usageApi.publicSettings.mockRejectedValue(relayError("unexpectedResponse"));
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
    // 还在登录页
    expect(
      screen.getByRole("heading", { name: "登录 LuchiKey" }),
    ).toBeInTheDocument();
  });

  it("says sign-up is closed instead of linking to it", async () => {
    usageApi.publicSettings.mockResolvedValue(
      gatewaySettings({ registrationEnabled: false }),
    );
    renderGate();

    expect(await screen.findByText("暂不开放注册")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "注册账号" })).toBeNull();
  });

  it("suggests resetting the password after two wrong ones", async () => {
    const user = userEvent.setup();
    relayAccountApi.login.mockRejectedValue(WRONG_PASSWORD);
    localStorage.setItem("luchikey-login-agreement", "r1");
    renderGate();
    await fillForm(user);
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());

    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "邮箱或密码不对",
    );
    expect(screen.queryByText(/密码多次输错会被暂时锁定/)).toBeNull();

    // 验证码失败后清空了，重新填一次
    await user.type(screen.getByLabelText("验证码"), "cd34");
    await user.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => expect(relayAccountApi.login).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/密码多次输错会被暂时锁定/)).toBeTruthy();
    // 密码那一行一个，提醒里一个
    expect(screen.getAllByRole("button", { name: "忘记密码" })).toHaveLength(2);
  });

  it("goes back from the two-factor step to the password form", async () => {
    const user = userEvent.setup();
    relayAccountApi.login.mockResolvedValue({
      status: "twoFactorRequired",
      emailMasked: "u***@example.com",
    });
    localStorage.setItem("luchikey-login-agreement", "r1");
    renderGate();
    await fillForm(user);
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(
      await screen.findByText(
        "输入 u***@example.com 绑定的验证器上的 6 位动态码",
      ),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "返回" }));
    // 回到密码那一步：邮箱留着，密码清空
    expect(await screen.findByLabelText("密码")).toHaveValue("");
    expect(screen.getByLabelText("邮箱")).toHaveValue("user@example.com");
    expect(relayAccountApi.loginTwoFactor).not.toHaveBeenCalled();
  });

  it("validates empty credentials before agreement and focuses the missing input", async () => {
    const user = userEvent.setup();
    renderGate();
    const emailInput = await screen.findByLabelText("邮箱");
    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("请输入邮箱");
    expect(emailInput).toHaveFocus();

    // 勾选协议只清除协议自身报错，不吞掉必填或提交报错
    await user.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("alert")).toHaveTextContent("请输入邮箱");
  });

  it("keeps register / skip / help footer pinned at the bottom of the sheet (C3-P1-2)", async () => {
    renderGate();
    const footer = await screen.findByTestId("lk-login-footer");
    expect(footer.className).toContain("sticky");
    expect(footer.className).toContain("bottom-0");
    expect(footer.className).toContain(
      "bg-[color-mix(in_srgb,var(--lk-page)_95%,transparent)]",
    );
    expect(footer.className).toContain(
      "[@media(prefers-reduced-transparency:reduce)]:bg-[var(--lk-page)]",
    );
    expect(footer.className).not.toMatch(/\[var\(--[^\]]+\)\]\//);
    expect(
      within(footer).getByRole("button", { name: "注册账号" }),
    ).toBeInTheDocument();
    expect(
      within(footer).getByRole("button", { name: "先不登录，只用本地切换" }),
    ).toBeInTheDocument();
    expect(within(footer).getByTestId("lk-login-help")).toBeInTheDocument();
  });
});
