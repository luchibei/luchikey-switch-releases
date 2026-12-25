import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { contactSettings, channel } from "../support/contact/contactFixtures";
import { relayError } from "./authFixtures";

const authApi = vi.hoisted(() => ({
  sendVerifyCode: vi.fn(),
  forgotPassword: vi.fn(),
  validateInvitation: vi.fn(),
  validatePromo: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({
  captcha: vi.fn(),
  loginTwoFactor: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const account = vi.hoisted(() => ({ signedIn: false }));
const support = vi.hoisted(() => ({ openTickets: vi.fn(), enabled: true }));

vi.mock("@/lib/api/relayAuthPublic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAuthPublic")>()),
  authApi,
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
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => support,
}));

import { ContactCenterProvider } from "@/components/luchikey/support/contact/ContactCenter";
import { FormAlert } from "@/components/luchikey/login/FormAlert";
import { ForgotPasswordForm } from "@/components/luchikey/login/ForgotPasswordForm";
import { TwoFactorStep } from "@/components/luchikey/login/TwoFactorStep";

function renderWithContact(ui: ReactNode) {
  usageApi.publicSettings.mockResolvedValue(
    contactSettings({
      contactChannels: [channel({ type: "email", value: "help@example.com" })],
    }),
  );
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ContactCenterProvider>{ui}</ContactCenterProvider>
    </QueryClientProvider>,
  );
}

/** 出错提示旁边的「联系客服」（提示框里：和页面上别处的同名链接分开） */
function contactLinkNextTo(alert: HTMLElement) {
  const box = alert.parentElement as HTMLElement;
  return within(box).getByRole("button", { name: "联系客服" });
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  authApi.forgotPassword.mockReset();
  relayAccountApi.captcha.mockReset().mockResolvedValue({
    captchaId: "cap-1",
    imageDataUrl: "data:image/png;base64,AA==",
    expiresIn: 300,
  });
  relayAccountApi.loginTwoFactor.mockReset();
  usageApi.publicSettings.mockReset();
  account.signedIn = false;
});

describe("contact support from the sign-in screens", () => {
  it("opens contact support with the recovery error as the detail", async () => {
    const user = userEvent.setup();
    authApi.forgotPassword.mockRejectedValue(
      relayError("forbidden", "PASSWORD_RESET_DISABLED", { status: 403 }),
    );
    renderWithContact(
      <ForgotPasswordForm
        initialEmail="user@example.com"
        onEmailChange={vi.fn()}
        onSignIn={vi.fn()}
        onReset={vi.fn()}
        onOpenWeb={vi.fn()}
      />,
    );

    await user.type(await screen.findByLabelText("验证码"), "ab12");
    await user.click(screen.getByRole("button", { name: "发送重设邮件" }));
    const alert = await screen.findByRole("alert");
    const message = alert.textContent ?? "";
    expect(message).toContain("站点没开放找回密码");
    // 链接不在 role="alert" 里：读屏只念原因
    expect(within(alert).queryByRole("button")).toBeNull();

    await user.click(contactLinkNextTo(alert));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("找回密码失败")).toBeInTheDocument();
    expect(
      within(dialog).getByTestId("lk-contact-problem-detail"),
    ).toHaveTextContent(message);
    // 没登录：不给提交工单
    expect(
      within(dialog).queryByRole("button", { name: "提交工单" }),
    ).toBeNull();
  });

  it("offers contact support when two-step verification fails", async () => {
    const user = userEvent.setup();
    relayAccountApi.loginTwoFactor.mockRejectedValue({
      kind: "network",
      message: "network down",
    });
    renderWithContact(
      <TwoFactorStep
        email="u***@example.com"
        onSignedIn={vi.fn()}
        onRestart={vi.fn()}
      />,
    );

    await user.type(screen.getByLabelText("6 位动态码"), "123456");
    const alert = await screen.findByRole("alert");
    await user.click(contactLinkNextTo(alert));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("两步验证失败")).toBeInTheDocument();
    expect(
      within(dialog).getByTestId("lk-contact-problem-detail"),
    ).toHaveTextContent(alert.textContent ?? "");
  });

  it("leaves the contact link out of alerts that are not request failures", () => {
    render(<FormAlert>请输入邮箱</FormAlert>);
    expect(screen.getByRole("alert")).toHaveTextContent("请输入邮箱");
    expect(screen.queryByRole("button", { name: "联系客服" })).toBeNull();
  });
});
