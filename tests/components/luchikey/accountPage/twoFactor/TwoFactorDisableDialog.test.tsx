import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../../utils/testQueryClient";
import {
  EMAIL_CODE,
  PASSWORD,
  SECRETS,
  SIGNED_IN,
  relayError,
  storedText,
} from "./totpFixtures";

const totpApi = vi.hoisted(() => ({
  method: vi.fn(),
  sendCode: vi.fn(),
  disable: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const account = vi.hoisted(() => ({
  status: null as unknown,
  reportError: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@/lib/api/relayTotp", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayTotp")>()),
  totpApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { TwoFactorDisableDialog } from "@/components/luchikey/accountPage/twoFactor/TwoFactorDisableDialog";

function renderDisable() {
  const client = createTestQueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <TwoFactorDisableDialog onClose={onClose} onCloseAutoFocus={vi.fn()} />
    </QueryClientProvider>,
  );
  return { client, invalidate, onClose };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  account.status = SIGNED_IN;
  account.reportError.mockReset();
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  totpApi.method.mockReset().mockResolvedValue("password");
  totpApi.sendCode.mockReset().mockResolvedValue(undefined);
  totpApi.disable.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("TwoFactorDisableDialog", () => {
  it("warns first and says only the identity is needed, not a code", async () => {
    renderDisable();
    const dialog = await screen.findByTestId("lk-totp-disable-dialog");

    expect(dialog).toHaveAccessibleDescription(
      /关闭后，登录只要密码，不再要验证器上的动态码，账号没那么安全了。/,
    );
    expect(
      within(dialog).getAllByText(
        "关闭后，登录只要密码，不再要验证器上的动态码，账号没那么安全了。",
      ).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      within(dialog).getByText(
        "关闭只需要验证身份（邮箱验证码或当前密码），不用输入动态码。",
      ),
    ).toBeInTheDocument();
    expect(
      await within(dialog).findByLabelText("当前密码"),
    ).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/动态码/)).toBeNull();
  });

  it("turns it off with the password, says so and refreshes the status", async () => {
    const user = userEvent.setup();
    const { client, invalidate, onClose } = renderDisable();
    const dialog = await screen.findByTestId("lk-totp-disable-dialog");

    const confirm = within(dialog).getByRole("button", { name: "确认关闭" });
    expect(confirm).toBeDisabled();
    await user.type(await within(dialog).findByLabelText("当前密码"), PASSWORD);
    await user.click(confirm);

    await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
    expect(totpApi.disable).toHaveBeenCalledWith({ password: PASSWORD });
    expect(toast.success).toHaveBeenCalledWith("两步验证已关闭");
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.totpStatus,
    });
    for (const secret of SECRETS) {
      expect(storedText(client)).not.toContain(secret);
    }
  });

  it("can verify with an email code instead", async () => {
    const user = userEvent.setup();
    totpApi.method.mockResolvedValue("email");
    const { onClose } = renderDisable();
    const dialog = await screen.findByTestId("lk-totp-disable-dialog");

    await user.click(
      await within(dialog).findByRole("button", { name: "发送验证码" }),
    );
    expect(totpApi.sendCode).toHaveBeenCalledTimes(1);
    await user.type(within(dialog).getByLabelText("邮箱验证码"), EMAIL_CODE);
    // 输满 6 位不自动提交：关闭两步验证要用户自己点确认
    expect(totpApi.disable).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "确认关闭" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
    expect(totpApi.disable).toHaveBeenCalledWith({ emailCode: EMAIL_CODE });
  });

  it("keeps the dialog open and clears the email code when it is wrong", async () => {
    const user = userEvent.setup();
    totpApi.method.mockResolvedValue("email");
    const wrong = relayError("INVALID_VERIFY_CODE");
    totpApi.disable.mockRejectedValue(wrong);
    const { onClose } = renderDisable();
    const dialog = await screen.findByTestId("lk-totp-disable-dialog");

    await user.click(
      await within(dialog).findByRole("button", { name: "发送验证码" }),
    );
    const input = within(dialog).getByLabelText("邮箱验证码");
    await user.type(input, EMAIL_CODE);
    await user.click(within(dialog).getByRole("button", { name: "确认关闭" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "验证码不对或已过期",
    );
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(account.reportError).toHaveBeenCalledWith(wrong);
    expect(onClose).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("refreshes and closes when it was already turned off elsewhere", async () => {
    const user = userEvent.setup();
    totpApi.disable.mockRejectedValue(relayError("TOTP_NOT_SETUP"));
    const { onClose, invalidate } = renderDisable();
    const dialog = await screen.findByTestId("lk-totp-disable-dialog");

    await user.type(await within(dialog).findByLabelText("当前密码"), PASSWORD);
    await user.click(within(dialog).getByRole("button", { name: "确认关闭" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
    expect(toast.info).toHaveBeenCalledWith("两步验证还没有开启");
    expect(toast.success).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.totpStatus,
    });
  });

  it("asks again for the method and offers a retry when it cannot be read", async () => {
    const user = userEvent.setup();
    totpApi.method
      .mockRejectedValueOnce({
        kind: "unexpectedResponse",
        status: 200,
        message: "unexpected body",
      })
      .mockResolvedValue("password");
    renderDisable();
    const dialog = await screen.findByTestId("lk-totp-disable-dialog");

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "没读到验证身份的方式",
    );
    await user.click(within(dialog).getByRole("button", { name: "重试" }));
    expect(
      await within(dialog).findByLabelText("当前密码"),
    ).toBeInTheDocument();
  });
});
