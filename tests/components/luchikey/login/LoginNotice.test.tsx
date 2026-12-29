import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { LoginNotice as LoginNoticeData } from "@/components/luchikey/account/RelayAccountProvider";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { AGREEMENT, gatewaySettings } from "./authFixtures";

const relayAccountApi = vi.hoisted(() => ({
  loginAgreement: vi.fn(),
  captcha: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const account = vi.hoisted(() => ({
  loginNotice: null as LoginNoticeData | null,
  showLoginNotice: vi.fn(),
  completeLogin: vi.fn(),
  skipLogin: vi.fn(),
  status: undefined,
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
  useOptionalRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayTransientState: () => ({
    loginOpen: false,
    loginNotice: account.loginNotice,
    gatewayError: null,
  }),
  useRelayErrorReporter: () => () => {},
}));

import { LoginNotice } from "@/components/luchikey/login/LoginNotice";
import { LoginScreen } from "@/components/luchikey/login/LoginScreen";

function renderScreen() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <LoginScreen />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  account.loginNotice = null;
  account.showLoginNotice.mockReset();
  relayAccountApi.loginAgreement.mockReset().mockResolvedValue(AGREEMENT);
  relayAccountApi.captcha.mockReset().mockResolvedValue({
    captchaId: "cap_1",
    imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    expiresIn: 300,
  });
  usageApi.publicSettings.mockReset().mockResolvedValue(gatewaySettings());
});

describe("LoginNotice", () => {
  it.each([
    ["passwordChanged", "密码已修改，请用新密码重新登录"],
    ["emailChanged", "登录邮箱已换成 new@example.com，请重新登录"],
    ["emailBound", "已绑定登录邮箱 new@example.com，请用它和刚设的密码登录"],
    [
      "signedOutEverywhere",
      "已退出这台电脑；其他设备的登录到期后不能再续期，请重新登录",
    ],
    ["passwordReset", "密码已重设，请用新密码登录"],
  ] as const)("says what happened after %s", (kind, text) => {
    render(
      <LoginNotice
        notice={{ kind, email: "new@example.com" }}
        onDismiss={vi.fn()}
      />,
    );
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent(text);
    // 不是出错：不念成警报，也不用红色
    expect(screen.queryByRole("alert")).toBeNull();
    expect(notice.className).not.toMatch(/danger/);
  });

  it("can be dismissed", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(
      <LoginNotice
        notice={{ kind: "passwordChanged", email: "user@example.com" }}
        onDismiss={onDismiss}
      />,
    );
    await user.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("sits above the sign-in form, fills in the email and puts the cursor in the password", async () => {
    const user = userEvent.setup();
    account.loginNotice = { kind: "emailChanged", email: "new@example.com" };
    renderScreen();

    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(
      "登录邮箱已换成 new@example.com，请重新登录",
    );
    const email = screen.getByLabelText("邮箱");
    expect(email).toHaveValue("new@example.com");
    expect(screen.getByLabelText("密码")).toHaveFocus();
    expect(
      notice.compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(account.showLoginNotice).toHaveBeenCalledWith(null);
    expect(email).toHaveFocus();
  });

  it("starts with an empty form and the cursor in the email without a notice", async () => {
    renderScreen();
    const email = await screen.findByLabelText("邮箱");
    expect(screen.queryByRole("status")).toBeNull();
    expect(email).toHaveValue("");
    expect(email).toHaveFocus();
  });

  it("only shows on the sign-in view", async () => {
    const user = userEvent.setup();
    account.loginNotice = {
      kind: "passwordChanged",
      email: "user@example.com",
    };
    renderScreen();
    await screen.findByRole("status");

    await user.click(screen.getByRole("button", { name: "注册账号" }));
    await screen.findByRole("heading", { name: "注册账号" });
    expect(screen.queryByRole("status")).toBeNull();
    // 注册页也带着这个邮箱
    expect(screen.getByLabelText("邮箱")).toHaveValue("user@example.com");

    await user.click(screen.getByRole("button", { name: "返回登录" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "密码已修改，请用新密码重新登录",
      ),
    );
  });
});
