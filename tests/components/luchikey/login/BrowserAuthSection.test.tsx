import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayAccountStatus } from "@/lib/api/relayAccount";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const browserAuthApi = vi.hoisted(() => ({
  start: vi.fn(),
  cancel: vi.fn(),
}));
const settingsState = vi.hoisted(() => ({
  data: undefined as Record<string, unknown> | undefined,
  isPending: false,
  isError: false,
}));

vi.mock("@/lib/api/relayAuthPublic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAuthPublic")>()),
  browserAuthApi,
}));
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/account/queries")
  >()),
  useGatewaySettings: () => settingsState,
}));

import { BrowserAuthSection } from "@/components/luchikey/login/BrowserAuthSection";

const SIGNED_IN: RelayAccountStatus = {
  signedIn: true,
  remembered: true,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
  user: { id: 12, email: "oauth@example.com", username: "oauth" },
};

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  browserAuthApi.start.mockReset();
  browserAuthApi.cancel.mockReset().mockResolvedValue(undefined);
  settingsState.isPending = false;
  settingsState.isError = false;
  settingsState.data = {
    googleOAuthEnabled: true,
    githubOAuthEnabled: true,
    qqOAuthEnabled: true,
    otherOAuthProviders: ["linuxdo", "wechat", "dingtalk", "oidc"],
    oidcProviderName: "Corp SSO",
    passkeyEnabled: true,
    externalCaptcha: true,
  };
});

function renderWithQuery(ui: ReactElement) {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      {ui}
    </QueryClientProvider>,
  );
}

describe("BrowserAuthSection", () => {
  it("renders enabled OAuth providers, Passkey, and external captcha button in login context", () => {
    renderWithQuery(<BrowserAuthSection context="login" />);

    expect(
      screen.getByRole("button", { name: "使用 Google 登录" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "使用 GitHub 登录" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "使用 QQ 登录" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "使用 LinuxDo 登录" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "使用 微信 登录" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "使用 钉钉 登录" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "使用 Corp SSO 登录" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "使用通行密钥登录" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "在浏览器中完成安全验证并登录" }),
    ).toBeInTheDocument();
  });

  it("shows waiting state, allows cancel, and completes login on callback", async () => {
    const user = userEvent.setup();
    const onSignedIn = vi.fn();
    let resolveAuth!: (status: RelayAccountStatus) => void;
    browserAuthApi.start.mockImplementationOnce(
      () =>
        new Promise<RelayAccountStatus>((resolve) => {
          resolveAuth = resolve;
        }),
    );

    renderWithQuery(
      <BrowserAuthSection context="login" onSignedIn={onSignedIn} />,
    );

    await user.click(screen.getByRole("button", { name: "使用 Google 登录" }));
    expect(browserAuthApi.start).toHaveBeenCalledWith("oauth", "google");
    expect(screen.getByTestId("lk-browser-auth-pending")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(browserAuthApi.cancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("lk-browser-auth-pending")).toBeNull();

    // 旧 promise 后置返回不会误触发 onSignedIn
    resolveAuth(SIGNED_IN);
    await Promise.resolve();
    expect(onSignedIn).not.toHaveBeenCalled();

    // 再次发起 Passkey 登录并成功返回
    browserAuthApi.start.mockResolvedValueOnce(SIGNED_IN);
    await user.click(screen.getByRole("button", { name: "使用通行密钥登录" }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(SIGNED_IN));
    expect(browserAuthApi.start).toHaveBeenLastCalledWith("passkey", null);
  });

  it("renders captcha channel only in forgot context and reports timeout", async () => {
    const user = userEvent.setup();
    browserAuthApi.start.mockRejectedValueOnce({
      kind: "timeout",
      reason: "BROWSER_AUTH_TIMEOUT",
      message: "timed out",
    });

    renderWithQuery(<BrowserAuthSection context="forgot" />);
    expect(
      screen.queryByRole("button", { name: /Google/ }),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "在浏览器中完成安全验证" }),
    );
    expect(browserAuthApi.start).toHaveBeenCalledWith("captcha", null);
    expect(
      await screen.findByText("浏览器验证已超时，请重试。"),
    ).toBeInTheDocument();
  });

  it("renders nothing when no browser auth channels are enabled", () => {
    settingsState.data = {
      googleOAuthEnabled: false,
      githubOAuthEnabled: false,
      otherOAuthProviders: [],
      passkeyEnabled: false,
      externalCaptcha: false,
    };
    const { container } = renderWithQuery(
      <BrowserAuthSection context="login" />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders safely without QueryClientProvider when settings prop is omitted or passed", () => {
    const { container: empty } = render(
      <BrowserAuthSection context="forgot" />,
    );
    expect(empty.firstChild).toBeNull();

    render(
      <BrowserAuthSection
        context="forgot"
        settings={{ externalCaptcha: true }}
      />,
    );
    expect(
      screen.getByRole("button", { name: "在浏览器中完成安全验证" }),
    ).toBeInTheDocument();
  });

  it("blocks starting browser auth when beforeStart gate returns false", async () => {
    const user = userEvent.setup();
    const beforeStart = vi.fn().mockReturnValue(false);
    render(
      <BrowserAuthSection
        context="login"
        settings={{ googleOAuthEnabled: true }}
        beforeStart={beforeStart}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Google/ }));
    expect(beforeStart).toHaveBeenCalledTimes(1);
    expect(browserAuthApi.start).not.toHaveBeenCalled();
  });

  it("P1-1 & P1-2: starts QQ OAuth and surfaces account-switch tips before and during browser auth", async () => {
    const user = userEvent.setup();
    browserAuthApi.start.mockReturnValueOnce(new Promise(() => {}));
    render(
      <BrowserAuthSection
        context="login"
        preferSwitchAccountHint
        settings={{ qqOAuthEnabled: true }}
      />,
    );
    expect(
      screen.getByTestId("lk-browser-auth-pre-switch-hint"),
    ).toHaveTextContent(/切换账号提示/);
    await user.click(screen.getByRole("button", { name: "使用 QQ 登录" }));
    expect(browserAuthApi.start).toHaveBeenCalledWith("oauth", "qq");
    expect(screen.getByTestId("lk-browser-auth-switch-hint")).toHaveTextContent(
      /若系统浏览器已登录其他账号/,
    );
  });
});
