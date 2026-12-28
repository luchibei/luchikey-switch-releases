import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import {
  CODES,
  GROUPED_SECRET,
  QR_MATRIX,
  SETUP,
  SETUP_TOKEN,
  SIGNED_IN,
  relayError,
} from "./totpFixtures";
import {
  CODE_LABEL,
  EXPIRED,
  openScan,
  renderSetup,
  verifyPassword,
} from "./setupHarness";

const totpApi = vi.hoisted(() => ({
  method: vi.fn(),
  sendCode: vi.fn(),
  setup: vi.fn(),
  enable: vi.fn(),
  saveRecoveryCodes: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const qrApi = vi.hoisted(() => ({ matrix: vi.fn() }));
const copyText = vi.hoisted(() => vi.fn());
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
vi.mock("@/lib/api/relayQr", () => ({ qrApi }));
vi.mock("@/lib/luchikey/secretClipboard", () => ({
  copySecret: copyText,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  account.status = SIGNED_IN;
  account.reportError.mockReset();
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  totpApi.method.mockReset().mockResolvedValue("password");
  totpApi.setup.mockReset().mockResolvedValue(SETUP);
  totpApi.enable.mockReset().mockResolvedValue(CODES);
  qrApi.matrix.mockReset().mockResolvedValue(QR_MATRIX);
  copyText.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("TwoFactorSetupDialog when things go wrong", () => {
  it("clears a wrong code, keeps the focus in the box and says why", async () => {
    const user = userEvent.setup();
    totpApi.enable
      .mockRejectedValueOnce(
        relayError("TOTP_INVALID_CODE", "twoFactorInvalid"),
      )
      .mockResolvedValueOnce(CODES);
    const { dialog, code } = await openScan(user);

    await user.type(code, "111111");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "动态码不对，请输入验证器上最新的 6 位数",
    );
    expect(code).toHaveValue("");
    await waitFor(() => expect(code).toHaveFocus());
    expect(code).toHaveAttribute("aria-invalid", "true");
    expect(account.reportError).toHaveBeenCalled();

    await user.type(code, "222222");
    await waitFor(() =>
      expect(totpApi.enable).toHaveBeenLastCalledWith("222222", SETUP_TOKEN),
    );
    expect(
      await within(dialog).findByRole("list", { name: "恢复码" }),
    ).toBeInTheDocument();
  });

  it("goes back to verifying when the time runs out, without the old key", async () => {
    const user = userEvent.setup();
    totpApi.setup.mockResolvedValue({ ...SETUP, expiresInSeconds: 1 });
    const { dialog } = await openScan(user);
    expect(within(dialog).getByRole("timer")).toHaveTextContent("还剩 0:01");

    expect(
      await within(dialog).findByText(EXPIRED, {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(GROUPED_SECRET)).toBeNull();
    expect(within(dialog).queryByLabelText(CODE_LABEL)).toBeNull();
    const password = await within(dialog).findByLabelText("当前密码");
    expect(password).toHaveValue("");
    await waitFor(() => expect(password).toHaveFocus());
    expect(totpApi.enable).not.toHaveBeenCalled();

    // 重新验证后拿到一次新的设置
    totpApi.setup.mockResolvedValue(SETUP);
    await verifyPassword(user, dialog);
    expect(
      await within(dialog).findByLabelText(CODE_LABEL),
    ).toBeInTheDocument();
    expect(totpApi.setup).toHaveBeenCalledTimes(2);
  });

  it("starts over when the gateway says the setup has expired", async () => {
    const user = userEvent.setup();
    totpApi.enable.mockRejectedValue(relayError("TOTP_SETUP_EXPIRED"));
    const { dialog, code } = await openScan(user);

    await user.type(code, "123456");
    expect(await within(dialog).findByText(EXPIRED)).toBeInTheDocument();
    expect(within(dialog).queryByText(GROUPED_SECRET)).toBeNull();
    expect(
      await within(dialog).findByLabelText("当前密码"),
    ).toBeInTheDocument();
  });

  it("marks the password as wrong, describes it and reports the error", async () => {
    const user = userEvent.setup();
    const wrong = relayError("PASSWORD_INCORRECT");
    totpApi.setup.mockRejectedValue(wrong);
    renderSetup();
    const dialog = await screen.findByTestId("lk-totp-setup-dialog");

    await verifyPassword(user, dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "密码不对",
    );
    const password = within(dialog).getByLabelText("当前密码");
    expect(password).toHaveAttribute("aria-invalid", "true");
    const describedBy = password.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)).toHaveTextContent("密码不对");
    expect(account.reportError).toHaveBeenCalledWith(wrong);
    await waitFor(() => expect(password).toHaveFocus());
    // 还在第一步，可以再试
    expect(within(dialog).queryByLabelText(CODE_LABEL)).toBeNull();
  });

  it("cannot be closed while a request is on its way", async () => {
    const user = userEvent.setup();
    totpApi.setup.mockReturnValue(new Promise(() => {}));
    const { onClose } = renderSetup();
    const dialog = await screen.findByTestId("lk-totp-setup-dialog");

    await verifyPassword(user, dialog);
    expect(within(dialog).getByRole("button", { name: "取消" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  // 在网页上已经开了：验明身份时（setup）或输码时（enable）都可能听到
  it.each(["setup", "enable"] as const)(
    "refreshes and closes when %s says it was turned on elsewhere",
    async (step) => {
      const user = userEvent.setup();
      totpApi[step].mockRejectedValue(
        relayError("TOTP_ALREADY_ENABLED", "conflict", 409),
      );
      const { onClose, invalidate } = renderSetup();
      const dialog = await screen.findByTestId("lk-totp-setup-dialog");

      await verifyPassword(user, dialog);
      if (step === "enable") {
        const code = await within(dialog).findByLabelText(CODE_LABEL);
        await user.type(code, "123456");
      }
      await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
      expect(toast.info).toHaveBeenCalledWith("两步验证已经开着了");
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: relayQueryKeys.totpStatus,
      });
    },
  );
});
