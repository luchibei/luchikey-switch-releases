import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const relayAccountApi = vi.hoisted(() => ({ loginTwoFactor: vi.fn() }));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));

import { TwoFactorStep } from "@/components/luchikey/login/TwoFactorStep";

const MASKED = "u***@example.com";
const SIGNED_IN = {
  signedIn: true,
  remembered: true,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
  user: { id: 42, email: "user@example.com", username: "lk" },
};
const WRONG_CODE = {
  kind: "twoFactorInvalid",
  reason: "TOTP_INVALID_CODE",
  status: 400,
  message: "invalid totp code",
};

function renderStep() {
  const onSignedIn = vi.fn();
  const onRestart = vi.fn();
  render(
    <TwoFactorStep
      email={MASKED}
      onSignedIn={onSignedIn}
      onRestart={onRestart}
    />,
  );
  return { onSignedIn, onRestart };
}

async function switchToRecovery(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "用恢复码" }));
  return screen.getByLabelText("恢复码");
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.loginTwoFactor.mockReset().mockResolvedValue({
    status: "signedIn",
    account: SIGNED_IN,
  });
});

describe("TwoFactorStep", () => {
  it("still signs in by itself once six digits are typed", async () => {
    const user = userEvent.setup();
    const { onSignedIn } = renderStep();

    expect(
      screen.getByText(`输入 ${MASKED} 绑定的验证器上的 6 位动态码`),
    ).toBeInTheDocument();
    const code = screen.getByLabelText("6 位动态码");
    expect(code).toHaveFocus();
    await user.type(code, "12a3456");
    await waitFor(() =>
      expect(relayAccountApi.loginTwoFactor).toHaveBeenCalledWith("123456"),
    );
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(SIGNED_IN));
  });

  it("clears a wrong six-digit code and keeps the focus in the box", async () => {
    const user = userEvent.setup();
    relayAccountApi.loginTwoFactor.mockRejectedValue(WRONG_CODE);
    renderStep();

    const code = screen.getByLabelText("6 位动态码");
    await user.type(code, "111111");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(code).toHaveValue("");
    await waitFor(() => expect(code).toHaveFocus());
  });

  it("switches to a recovery code field with its own label and hint", async () => {
    const user = userEvent.setup();
    renderStep();

    const input = await switchToRecovery(user);
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(screen.queryByLabelText("6 位动态码")).toBeNull();
    expect(
      screen.getByText(`验证器不在手边时，可以用恢复码登录 ${MASKED}`),
    ).toBeInTheDocument();
    const hint = screen.getByText("开启两步验证时保存的恢复码，每个只能用一次");
    expect(input.getAttribute("aria-describedby")).toContain(hint.id);
    expect(screen.getByRole("button", { name: "验证并登录" })).toBeDisabled();
  });

  it("keeps only letters, digits and one dash, in capitals, at most nine", async () => {
    const user = userEvent.setup();
    renderStep();
    const input = await switchToRecovery(user);

    await user.type(input, "ab cd!e_f-gh-jk");
    expect(input).toHaveValue("ABCDEF-GH");

    await user.clear(input);
    await user.click(input);
    await user.paste("  abcd-efgh\n");
    expect(input).toHaveValue("ABCD-EFGH");

    // 多出来的短横去掉：不然 9 个字符里凑不满 8 位
    await user.clear(input);
    await user.click(input);
    await user.paste("abcd--efgh");
    expect(input).toHaveValue("ABCD-EFGH");
    expect(screen.getByRole("button", { name: "验证并登录" })).toBeEnabled();
  });

  it("waits for the button and sends the eight characters without the dash", async () => {
    const user = userEvent.setup();
    const { onSignedIn } = renderStep();
    const input = await switchToRecovery(user);
    const submit = screen.getByRole("button", { name: "验证并登录" });

    await user.type(input, "abcd-efg");
    expect(submit).toBeDisabled();
    await user.type(input, "h");
    expect(input).toHaveValue("ABCD-EFGH");
    // 输满了也不自动提交：恢复码每个只能用一次
    expect(relayAccountApi.loginTwoFactor).not.toHaveBeenCalled();
    expect(submit).toBeEnabled();

    await user.click(submit);
    await waitFor(() =>
      expect(relayAccountApi.loginTwoFactor).toHaveBeenCalledWith("ABCDEFGH"),
    );
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(SIGNED_IN));
  });

  it("accepts a code typed without the dash", async () => {
    const user = userEvent.setup();
    renderStep();
    const input = await switchToRecovery(user);

    await user.type(input, "abcdefgh{Enter}");
    await waitFor(() =>
      expect(relayAccountApi.loginTwoFactor).toHaveBeenCalledWith("ABCDEFGH"),
    );
  });

  it("says the recovery code is wrong or used, and keeps it for editing", async () => {
    const user = userEvent.setup();
    relayAccountApi.loginTwoFactor.mockRejectedValue(WRONG_CODE);
    renderStep();
    const input = await switchToRecovery(user);

    await user.type(input, "ABCD-EFGH");
    await user.click(screen.getByRole("button", { name: "验证并登录" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "恢复码不对，或者已经用过了",
    );
    expect(input).toHaveValue("ABCD-EFGH");
    expect(input).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(input).toHaveFocus());
  });

  it("goes back to the password step when the sign-in has expired", async () => {
    const user = userEvent.setup();
    relayAccountApi.loginTwoFactor.mockRejectedValue({
      kind: "twoFactorExpired",
      status: 400,
      message: "2fa session expired",
    });
    const { onRestart } = renderStep();
    const input = await switchToRecovery(user);

    await user.type(input, "ABCD-EFGH{Enter}");
    await waitFor(() =>
      expect(onRestart).toHaveBeenCalledWith("验证超时，请重新输入密码登录"),
    );
  });

  it("switches back to the six-digit code with an empty box", async () => {
    const user = userEvent.setup();
    relayAccountApi.loginTwoFactor.mockRejectedValue(WRONG_CODE);
    renderStep();
    const input = await switchToRecovery(user);
    await user.type(input, "ABCD-EFGH{Enter}");
    await screen.findByRole("alert");

    await user.click(screen.getByRole("button", { name: "用动态码" }));
    const code = screen.getByLabelText("6 位动态码");
    expect(code).toHaveValue("");
    expect(code).toHaveFocus();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByText(`输入 ${MASKED} 绑定的验证器上的 6 位动态码`),
    ).toBeInTheDocument();
  });
});
