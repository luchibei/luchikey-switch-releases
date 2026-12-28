import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../../utils/testQueryClient";
import {
  CODES,
  ENABLED_AT,
  PASSWORD,
  SETUP,
  SIGNED_IN,
  STATUS_OFF,
  STATUS_ON,
  QR_MATRIX,
} from "./totpFixtures";

const totpApi = vi.hoisted(() => ({
  status: vi.fn(),
  method: vi.fn(),
  sendCode: vi.fn(),
  setup: vi.fn(),
  enable: vi.fn(),
  disable: vi.fn(),
  regenerate: vi.fn(),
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

import { TwoFactorRow } from "@/components/luchikey/accountPage/TwoFactorRow";

const STAYS_SIGNED_IN =
  "开启或关闭两步验证都不会让本应用退出登录，下次登录时按新的设置来。";
const WARN_CLASS = "text-[var(--lk-status-warn-fg)]";

function renderRow() {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <TwoFactorRow />
    </QueryClientProvider>,
  );
  return client;
}

/**
 * 这一行（浅底圆角的 lk-row）。默认等状态读完再取：读取中和「已开启」是两个不同的组件，
 * 状态一到 React 就换掉整行的节点，先取到的旧节点已经不在页面上了。
 */
async function findRow({ settled = true } = {}): Promise<HTMLElement> {
  if (settled) {
    await waitFor(() =>
      expect(screen.queryByText("正在读取两步验证的状态…")).toBeNull(),
    );
  }
  const title = await screen.findByText("两步验证");
  const row = title.closest(".lk-row");
  if (!(row instanceof HTMLElement)) throw new Error("no two-factor row");
  return row;
}

function enabledDate(date: Date): string {
  return new Intl.DateTimeFormat("zh", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  account.status = SIGNED_IN;
  account.reportError.mockReset();
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  totpApi.status.mockReset().mockResolvedValue(STATUS_ON);
  totpApi.method.mockReset().mockResolvedValue("password");
  totpApi.setup.mockReset().mockResolvedValue(SETUP);
  totpApi.enable.mockReset().mockResolvedValue(CODES);
  totpApi.disable.mockReset().mockResolvedValue(undefined);
  totpApi.regenerate.mockReset().mockResolvedValue(CODES);
  qrApi.matrix.mockReset().mockResolvedValue(QR_MATRIX);
  copyText.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("TwoFactorRow", () => {
  it("shows when it was turned on, the codes left and what can be done", async () => {
    renderRow();
    const row = await findRow();

    await within(row).findByText("已开启");
    expect(row).toHaveTextContent(`${enabledDate(ENABLED_AT)} 开启`);
    const left = within(row).getByText("剩余 5 个恢复码");
    expect(left).not.toHaveClass(WARN_CLASS);
    expect(
      within(row).getByRole("button", { name: "重新生成恢复码" }),
    ).toBeInTheDocument();
    expect(
      within(row).getByRole("button", { name: "关闭两步验证" }),
    ).toHaveTextContent("关闭");
    expect(within(row).getByText(STAYS_SIGNED_IN)).toBeInTheDocument();
  });

  it("marks the codes amber at two or fewer and suggests new ones at zero", async () => {
    totpApi.status.mockResolvedValue({
      ...STATUS_ON,
      recoveryCodesRemaining: 2,
    });
    const client = renderRow();
    const row = await findRow();
    expect(await within(row).findByText("剩余 2 个恢复码")).toHaveClass(
      WARN_CLASS,
    );

    totpApi.status.mockResolvedValue({
      ...STATUS_ON,
      recoveryCodesRemaining: 0,
    });
    await act(() => client.invalidateQueries());
    expect(
      await within(row).findByText("没有可用的恢复码了，建议重新生成"),
    ).toHaveClass(WARN_CLASS);
  });

  it("offers to turn it on when it is off", async () => {
    totpApi.status.mockResolvedValue(STATUS_OFF);
    renderRow();
    const row = await findRow();

    expect(await within(row).findByText("未开启")).toBeInTheDocument();
    expect(
      within(row).getByText(
        "开启后，登录时除了密码，还要输入验证器应用上的 6 位动态码",
      ),
    ).toBeInTheDocument();
    expect(
      within(row).getByRole("button", { name: "开启两步验证" }),
    ).toHaveTextContent("开启");
    expect(within(row).getByText(STAYS_SIGNED_IN)).toBeInTheDocument();
  });

  it("only says the site does not offer it when the feature is off", async () => {
    totpApi.status.mockResolvedValue({ ...STATUS_OFF, featureEnabled: false });
    renderRow();
    const row = await findRow();

    expect(
      await within(row).findByText("站点没有开放两步验证"),
    ).toBeInTheDocument();
    expect(within(row).queryAllByRole("button")).toHaveLength(0);
  });

  it("says the site paused it when it is on but the feature is off", async () => {
    totpApi.status.mockResolvedValue({ ...STATUS_ON, featureEnabled: false });
    renderRow();
    const row = await findRow();

    expect(
      await within(row).findByText(
        "站点暂时关掉了两步验证，现在登录不用输入动态码",
      ),
    ).toBeInTheDocument();
    expect(
      within(row).getByRole("button", { name: "关闭两步验证" }),
    ).toBeInTheDocument();
    expect(
      within(row).queryByRole("button", { name: "重新生成恢复码" }),
    ).toBeNull();
  });

  it("shows loading, then the reason and a retry when the status fails", async () => {
    const user = userEvent.setup();
    let fail: (error: unknown) => void = () => {};
    totpApi.status
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject;
        }),
      )
      .mockResolvedValue(STATUS_OFF);
    renderRow();
    const row = await findRow({ settled: false });

    expect(
      await within(row).findByText("正在读取两步验证的状态…"),
    ).toBeInTheDocument();
    await act(async () => {
      fail({ kind: "unexpectedResponse", status: 200, message: "bad body" });
    });
    expect(
      await within(row).findByText(/没读到两步验证的状态/),
    ).toBeInTheDocument();

    await user.click(within(row).getByRole("button", { name: "重试" }));
    expect(await within(row).findByText("未开启")).toBeInTheDocument();
  });

  it("opens the setup dialog and gives the focus back to the button on cancel", async () => {
    const user = userEvent.setup();
    totpApi.status.mockResolvedValue(STATUS_OFF);
    renderRow();
    const row = await findRow();
    const enable = await within(row).findByRole("button", {
      name: "开启两步验证",
    });

    await user.click(enable);
    const dialog = await screen.findByTestId("lk-totp-setup-dialog");
    await within(dialog).findByLabelText("当前密码");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    await waitFor(() =>
      expect(screen.queryByTestId("lk-totp-setup-dialog")).toBeNull(),
    );
    await waitFor(() => expect(enable).toHaveFocus());
  });

  it("keeps the setup dialog on the codes after the status turns to on", async () => {
    const user = userEvent.setup();
    totpApi.status
      .mockResolvedValueOnce(STATUS_OFF)
      .mockResolvedValue(STATUS_ON);
    renderRow();
    const row = await findRow();

    await user.click(
      await within(row).findByRole("button", { name: "开启两步验证" }),
    );
    const dialog = await screen.findByTestId("lk-totp-setup-dialog");
    await user.type(await within(dialog).findByLabelText("当前密码"), PASSWORD);
    await user.click(within(dialog).getByRole("button", { name: "下一步" }));
    await user.type(
      await within(dialog).findByLabelText("验证器上的 6 位动态码"),
      "123456",
    );

    // 这一行已经刷新成「已开启」，对话框还停在恢复码上
    const nextRow = await findRow();
    expect(await within(nextRow).findByText("已开启")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("lk-totp-setup-dialog")).getByRole("list", {
        name: "恢复码",
      }),
    ).toBeInTheDocument();

    await user.click(
      within(dialog).getByRole("checkbox", { name: "我已经把恢复码存好了" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "完成" }));
    await waitFor(() =>
      expect(screen.queryByTestId("lk-totp-setup-dialog")).toBeNull(),
    );
    // 「开启」按钮已经没了：焦点给这一行
    await waitFor(() => expect(nextRow.parentElement).toHaveFocus());
  });

  it("turns it off, refreshes the row and keeps the focus in the row", async () => {
    const user = userEvent.setup();
    totpApi.status
      .mockResolvedValueOnce(STATUS_ON)
      .mockResolvedValue(STATUS_OFF);
    renderRow();
    const row = await findRow();

    await user.click(
      await within(row).findByRole("button", { name: "关闭两步验证" }),
    );
    const dialog = await screen.findByTestId("lk-totp-disable-dialog");
    await user.type(await within(dialog).findByLabelText("当前密码"), PASSWORD);
    await user.click(within(dialog).getByRole("button", { name: "确认关闭" }));

    await waitFor(() =>
      expect(screen.queryByTestId("lk-totp-disable-dialog")).toBeNull(),
    );
    expect(toast.success).toHaveBeenCalledWith("两步验证已关闭");
    const nextRow = await findRow();
    expect(await within(nextRow).findByText("未开启")).toBeInTheDocument();
    await waitFor(() => expect(nextRow.parentElement).toHaveFocus());
  });
});
