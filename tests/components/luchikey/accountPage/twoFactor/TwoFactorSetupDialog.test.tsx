import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import {
  CODES,
  EMAIL,
  EMAIL_CODE,
  GROUPED_SECRET,
  PASSWORD,
  QR_MATRIX,
  SAVED_PATH,
  SECRET,
  SECRETS,
  SETUP,
  SETUP_TOKEN,
  SIGNED_IN,
  callsText,
  storedText,
} from "./totpFixtures";
import { CODE_LABEL, openScan, renderSetup } from "./setupHarness";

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

/** 照常输出，只是记下来：看有没有把秘密打进日志 */
function spyOnConsole() {
  return (["log", "info", "warn", "error", "debug"] as const).map((method) =>
    vi.spyOn(console, method),
  );
}

let consoleSpies: ReturnType<typeof spyOnConsole> = [];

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
  totpApi.setup.mockReset().mockResolvedValue(SETUP);
  totpApi.enable.mockReset().mockResolvedValue(CODES);
  totpApi.saveRecoveryCodes.mockReset().mockResolvedValue(SAVED_PATH);
  qrApi.matrix.mockReset().mockResolvedValue(QR_MATRIX);
  copyText.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  toast.warning.mockReset();
  consoleSpies = spyOnConsole();
});

afterEach(() => {
  consoleSpies.forEach((spy) => spy.mockRestore());
});

describe("TwoFactorSetupDialog", () => {
  it("verifies the password, shows the QR code and the key, and turns on with the code", async () => {
    const user = userEvent.setup();
    const { dialog, code, client, invalidate } = await openScan(user);
    expect(totpApi.setup).toHaveBeenCalledWith({ password: PASSWORD });

    // 二维码里的地址换成了 LuchiKey 的名字，密钥照旧
    expect(
      await within(dialog).findByRole("img", {
        name: "两步验证的二维码，用验证器应用扫描",
      }),
    ).toBeInTheDocument();
    const qrText = String(qrApi.matrix.mock.lastCall?.[0]);
    expect(qrText.startsWith(`otpauth://totp/LuchiKey:${EMAIL}?`)).toBe(true);
    expect(new URLSearchParams(qrText.split("?")[1]).get("issuer")).toBe(
      "LuchiKey",
    );
    expect(qrText).toContain(`secret=${SECRET}`);
    expect(qrText).not.toMatch(/sub2api/i);

    // 手动添加：账户、四个一组的密钥、基于时间；还剩多久
    expect(within(dialog).getByText(GROUPED_SECRET)).toBeInTheDocument();
    expect(within(dialog).getByText(EMAIL)).toBeInTheDocument();
    expect(within(dialog).getByText("基于时间")).toBeInTheDocument();
    expect(within(dialog).getByRole("timer")).toHaveTextContent(
      /还剩 (5:00|4:5\d)/,
    );
    expect(code).toHaveFocus();

    // 密钥只在对话框里：查询缓存、本地存储里都没有
    expect(storedText(client)).toContain("totp-method");
    for (const secret of SECRETS) {
      expect(storedText(client)).not.toContain(secret);
    }

    await user.type(code, "123456");
    await waitFor(() =>
      expect(totpApi.enable).toHaveBeenCalledWith("123456", SETUP_TOKEN),
    );
    const list = await within(dialog).findByRole("list", { name: "恢复码" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(CODES);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.totpStatus,
    });
    await waitFor(() => expect(list).toHaveFocus());

    for (const secret of SECRETS) {
      expect(storedText(client)).not.toContain(secret);
    }
    expect(callsText(...consoleSpies)).not.toMatch(
      new RegExp(SECRETS.join("|")),
    );
  });

  it("does not let the codes step be closed until the codes are saved", async () => {
    const user = userEvent.setup();
    const { dialog, code, onClose } = await openScan(user);
    await user.type(code, "123456");
    await within(dialog).findByRole("list", { name: "恢复码" });

    // 没有取消，Esc 也关不掉
    expect(within(dialog).queryByRole("button", { name: "取消" })).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("lk-totp-setup-dialog")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    const done = within(dialog).getByRole("button", { name: "完成" });
    expect(done).toBeDisabled();

    await user.click(within(dialog).getByRole("button", { name: "复制全部" }));
    expect(copyText).toHaveBeenCalledWith(CODES.join("\n"));
    await waitFor(() =>
      expect(toast.success).toHaveBeenLastCalledWith(
        "已复制，请马上粘贴保存（尽量不进剪贴板历史，60 秒后清除）",
      ),
    );

    await user.click(
      within(dialog).getByRole("button", { name: "保存为 TXT" }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenLastCalledWith(`已保存到 ${SAVED_PATH}`),
    );
    const lines = String(totpApi.saveRecoveryCodes.mock.lastCall?.[0]).split(
      "\n",
    );
    expect(lines[0]).toBe("LuchiKey 两步验证恢复码（每个只能用一次）");
    expect(lines[1]).toBe(`账户：${EMAIL}`);
    expect(lines[2]).toMatch(/^生成时间：\S/);
    expect(lines[3]).toBe("");
    expect(lines.slice(4, 4 + CODES.length)).toEqual(CODES);
    // 提示里不带码
    expect(callsText(toast.success, toast.error, toast.info)).not.toMatch(
      new RegExp(CODES.join("|")),
    );

    await user.click(
      within(dialog).getByRole("checkbox", { name: "我已经把恢复码存好了" }),
    );
    expect(done).toBeEnabled();
    await user.click(done);
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it("verifies with an email code when the site uses email verification", async () => {
    const user = userEvent.setup();
    totpApi.method.mockResolvedValue("email");
    renderSetup();
    const dialog = await screen.findByTestId("lk-totp-setup-dialog");

    const send = await within(dialog).findByRole("button", {
      name: "发送验证码",
    });
    expect(
      within(dialog).getByText(`验证码会发到登录邮箱 ${EMAIL}`),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "下一步" }),
    ).toBeDisabled();
    await user.click(send);
    expect(totpApi.sendCode).toHaveBeenCalledTimes(1);
    expect(
      await within(dialog).findByText(`验证码已发到 ${EMAIL}，15 分钟内有效`),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: /秒后重发/ }),
    ).toBeDisabled();

    const input = within(dialog).getByLabelText("邮箱验证码");
    await waitFor(() => expect(input).toHaveFocus());
    await user.type(input, EMAIL_CODE);
    await user.click(within(dialog).getByRole("button", { name: "下一步" }));
    expect(totpApi.setup).toHaveBeenCalledWith({ emailCode: EMAIL_CODE });
    expect(
      await within(dialog).findByLabelText(CODE_LABEL),
    ).toBeInTheDocument();
  });

  it("closes on Escape or cancel before anything was set up", async () => {
    const user = userEvent.setup();
    const { onClose } = renderSetup();
    const dialog = await screen.findByTestId("lk-totp-setup-dialog");
    await within(dialog).findByLabelText("当前密码");

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenLastCalledWith(false);
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("shows fallback warning instead of promising 60s auto-clear when secret clipboard degrades", async () => {
    const user = userEvent.setup();
    copyText.mockResolvedValue({
      protection: "fallback",
      clearAfterSecs: null,
    });
    const { dialog, code } = await openScan(user);

    await user.click(within(dialog).getByRole("button", { name: "复制密钥" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(SECRET));
    expect(toast.success).not.toHaveBeenCalledWith(
      expect.stringContaining("60 秒后清除"),
    );
    expect(toast.warning).toHaveBeenCalledWith(
      expect.stringContaining("不会自动清除"),
    );
    expect(
      within(dialog).getByTestId("lk-totp-secret-copy-fallback"),
    ).toHaveTextContent("不会自动清除");

    toast.warning.mockReset();
    toast.success.mockReset();

    await user.type(code, "123456");
    await within(dialog).findByRole("list", { name: "恢复码" });

    await user.click(within(dialog).getByRole("button", { name: "复制全部" }));
    await waitFor(() =>
      expect(copyText).toHaveBeenCalledWith(CODES.join("\n")),
    );
    expect(toast.success).not.toHaveBeenCalledWith(
      expect.stringContaining("60 秒后清除"),
    );
    expect(toast.warning).toHaveBeenCalledWith(
      expect.stringContaining("不会自动清除"),
    );
    expect(
      within(dialog).getByText(/已通过普通剪贴板复制恢复码/),
    ).toBeInTheDocument();
  });
});
