import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import type { RelayError } from "@/lib/api/relayAccount";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({ captcha: vi.fn() }));
const authApi = vi.hoisted(() => ({ forgotPassword: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayAuthPublic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAuthPublic")>()),
  authApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    status: {
      signedIn: true,
      user: { id: 10 },
      host: "sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
    },
  }),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { ForgotCurrentPasswordLink } from "@/components/luchikey/accountPage/profile/ForgotCurrentPasswordLink";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.captcha.mockReset();
  authApi.forgotPassword.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

function renderInParentForm(email = "user@example.com") {
  const onParentSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
  const client = createTestQueryClient();
  client.setQueryData(relayQueryKeys.status, {
    signedIn: true,
    user: { id: 10 },
    host: "sub2api.luchikey.com",
  });
  client.setQueryData(relayQueryKeys.publicSettings, {
    passwordResetEnabled: true,
    externalCaptcha: false,
  });
  const utils = render(
    <QueryClientProvider client={client}>
      <form onSubmit={onParentSubmit} data-testid="parent-form">
        <ForgotCurrentPasswordLink email={email} />
      </form>
    </QueryClientProvider>,
  );
  return { ...utils, client, onParentSubmit };
}

describe("ForgotCurrentPasswordLink", () => {
  it("lazy-expands inline captcha with no nested form, submits captcha payload, and intercepts Enter", async () => {
    const user = userEvent.setup();
    relayAccountApi.captcha.mockResolvedValue({
      captchaId: "cap-1",
      imageDataUrl: "data:image/png;base64,AAAA",
      expiresIn: 120,
    });
    authApi.forgotPassword.mockResolvedValue(undefined);

    const { onParentSubmit } = renderInParentForm();

    // Captcha must NOT be fetched before clicking trigger
    expect(relayAccountApi.captcha).not.toHaveBeenCalled();

    const trigger = screen.getByRole("button", { name: "发送重设密码邮件" });
    await user.click(trigger);

    const captchaBlock = await screen.findByTestId(
      "lk-forgot-password-captcha",
    );
    expect(
      screen.getByTestId("parent-form").querySelectorAll("form"),
    ).toHaveLength(0);
    await waitFor(() =>
      expect(relayAccountApi.captcha).toHaveBeenCalledTimes(1),
    );

    const input = within(captchaBlock).getByLabelText("验证码");
    await waitFor(() =>
      expect(
        within(captchaBlock).getByRole("button", { name: "发送重设密码邮件" }),
      ).not.toBeDisabled(),
    );

    await user.type(input, "Ab12{Enter}");

    await waitFor(() =>
      expect(authApi.forgotPassword).toHaveBeenCalledWith("user@example.com", {
        captchaId: "cap-1",
        captchaAnswer: "Ab12",
      }),
    );
    expect(onParentSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "重设密码邮件已发往 user@example.com",
    );
    // Cooldown disables trigger button for 30s
    expect(screen.getByRole("button", { name: /30|29/ })).toBeDisabled();
  });

  it("refreshes captcha and refocuses input on CAPTCHA_MISMATCH", async () => {
    const user = userEvent.setup();
    relayAccountApi.captcha
      .mockResolvedValueOnce({
        captchaId: "cap-1",
        imageDataUrl: "data:image/png;base64,AAAA",
        expiresIn: 120,
      })
      .mockResolvedValueOnce({
        captchaId: "cap-2",
        imageDataUrl: "data:image/png;base64,BBBB",
        expiresIn: 120,
      });
    const mismatch: RelayError = {
      kind: "captchaInvalid",
      reason: "CAPTCHA_MISMATCH",
      status: 400,
      message: "captcha mismatch",
    };
    authApi.forgotPassword.mockRejectedValueOnce(mismatch);

    renderInParentForm();

    await user.click(screen.getByRole("button", { name: "发送重设密码邮件" }));
    const captchaBlock = await screen.findByTestId(
      "lk-forgot-password-captcha",
    );
    const input = within(captchaBlock).getByLabelText("验证码");
    await waitFor(() =>
      expect(
        within(captchaBlock).getByRole("button", { name: "发送重设密码邮件" }),
      ).not.toBeDisabled(),
    );

    await user.type(input, "WRNG");
    await user.click(
      within(captchaBlock).getByRole("button", { name: "发送重设密码邮件" }),
    );

    await waitFor(() =>
      expect(relayAccountApi.captcha).toHaveBeenCalledTimes(2),
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();
  });

  it("resets expanded captcha and sent status when email prop changes", async () => {
    const user = userEvent.setup();
    relayAccountApi.captcha.mockResolvedValue({
      captchaId: "cap-1",
      imageDataUrl: "data:image/png;base64,AAAA",
      expiresIn: 120,
    });

    const { rerender, client } = renderInParentForm("a@example.com");
    await user.click(screen.getByRole("button", { name: "发送重设密码邮件" }));
    expect(
      await screen.findByTestId("lk-forgot-password-captcha"),
    ).toBeInTheDocument();

    rerender(
      <QueryClientProvider client={client}>
        <form data-testid="parent-form">
          <ForgotCurrentPasswordLink email="b@example.com" />
        </form>
      </QueryClientProvider>,
    );

    expect(screen.queryByTestId("lk-forgot-password-captcha")).toBeNull();
  });

  it("re-arms captcha auto-renewal timer after refresh with identical expiresIn", async () => {
    const user = userEvent.setup();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    relayAccountApi.captcha
      .mockResolvedValueOnce({
        captchaId: "cap-a",
        imageDataUrl: "data:image/png;base64,AAAA",
        expiresIn: 120,
      })
      .mockResolvedValueOnce({
        captchaId: "cap-b",
        imageDataUrl: "data:image/png;base64,BBBB",
        expiresIn: 120,
      });

    renderInParentForm();
    await user.click(screen.getByRole("button", { name: "发送重设密码邮件" }));
    const captchaBlock = await screen.findByTestId(
      "lk-forgot-password-captcha",
    );
    await waitFor(() =>
      expect(relayAccountApi.captcha).toHaveBeenCalledTimes(1),
    );
    const renewCallsBefore = setTimeoutSpy.mock.calls.filter(
      (call) => call[1] === 105_000,
    ).length;
    expect(renewCallsBefore).toBe(1);

    await user.click(
      within(captchaBlock).getByRole("button", { name: "换一张验证码" }),
    );
    await waitFor(() =>
      expect(relayAccountApi.captcha).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => {
      const renewCallsAfter = setTimeoutSpy.mock.calls.filter(
        (call) => call[1] === 105_000,
      ).length;
      expect(renewCallsAfter).toBe(2);
    });
    setTimeoutSpy.mockRestore();
  });
});
