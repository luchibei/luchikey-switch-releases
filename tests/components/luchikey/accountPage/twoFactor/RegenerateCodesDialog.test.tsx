import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../../utils/testQueryClient";
import {
  CODES,
  EMAIL,
  PASSWORD,
  SAVED_PATH,
  SECRETS,
  SIGNED_IN,
  relayError,
  storedText,
} from "./totpFixtures";

const totpApi = vi.hoisted(() => ({
  method: vi.fn(),
  sendCode: vi.fn(),
  regenerate: vi.fn(),
  saveRecoveryCodes: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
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
vi.mock("@/lib/luchikey/secretClipboard", () => ({
  copySecret: copyText,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { RegenerateCodesDialog } from "@/components/luchikey/accountPage/twoFactor/RegenerateCodesDialog";

function renderRegenerate() {
  const client = createTestQueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <RegenerateCodesDialog onClose={onClose} onCloseAutoFocus={vi.fn()} />
    </QueryClientProvider>,
  );
  return { client, invalidate, onClose };
}

async function regenerateWithPassword(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
) {
  await user.type(await within(dialog).findByLabelText("当前密码"), PASSWORD);
  await user.click(
    within(dialog).getByRole("button", { name: "生成新的恢复码" }),
  );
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
  totpApi.regenerate.mockReset().mockResolvedValue(CODES);
  totpApi.saveRecoveryCodes.mockReset().mockResolvedValue(SAVED_PATH);
  copyText.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("RegenerateCodesDialog", () => {
  it("explains that every old code stops working before asking for the password", async () => {
    renderRegenerate();
    const dialog = await screen.findByTestId("lk-totp-regenerate-dialog");

    expect(
      within(dialog).getByText("验证身份后生成 8 个新的恢复码"),
    ).toBeInTheDocument();
    expect(dialog).toHaveAccessibleDescription(
      /生成后，所有旧的恢复码马上作废，包括还没用过的。新的恢复码只显示这一次。/,
    );
    expect(
      within(dialog).getAllByText(
        "生成后，所有旧的恢复码马上作废，包括还没用过的。新的恢复码只显示这一次。",
      ).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      await within(dialog).findByLabelText("当前密码"),
    ).toBeInTheDocument();
    expect(totpApi.regenerate).not.toHaveBeenCalled();
  });

  it("shows the new codes once, cannot be closed until they are saved, then closes", async () => {
    const user = userEvent.setup();
    const { client, invalidate, onClose } = renderRegenerate();
    const dialog = await screen.findByTestId("lk-totp-regenerate-dialog");

    await regenerateWithPassword(user, dialog);
    expect(totpApi.regenerate).toHaveBeenCalledWith({ password: PASSWORD });
    const list = await within(dialog).findByRole("list", { name: "恢复码" });
    expect(within(dialog).getByText("新的恢复码")).toBeInTheDocument();
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(CODES);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.totpStatus,
    });

    await user.keyboard("{Escape}");
    expect(screen.getByTestId("lk-totp-regenerate-dialog")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(within(dialog).queryByRole("button", { name: "取消" })).toBeNull();

    await user.click(
      within(dialog).getByRole("button", { name: "保存为 TXT" }),
    );
    await waitFor(() =>
      expect(totpApi.saveRecoveryCodes).toHaveBeenCalledTimes(1),
    );
    const content = String(totpApi.saveRecoveryCodes.mock.lastCall?.[0]);
    expect(content).toContain(`账户：${EMAIL}`);
    expect(content.trimEnd().split("\n").slice(-CODES.length)).toEqual(CODES);

    for (const secret of SECRETS) {
      expect(storedText(client)).not.toContain(secret);
    }

    const done = within(dialog).getByRole("button", { name: "完成" });
    expect(done).toBeDisabled();
    await user.click(
      within(dialog).getByRole("checkbox", { name: "我已经把恢复码存好了" }),
    );
    await user.click(done);
    // 按钮没换（还是「重新生成恢复码」「关闭」）：焦点照常回到打开它的按钮
    expect(onClose).toHaveBeenCalledWith(false);
  });

  it("says why when saving the file fails, without the codes", async () => {
    const user = userEvent.setup();
    totpApi.saveRecoveryCodes.mockRejectedValue("要保存的内容太大");
    renderRegenerate();
    const dialog = await screen.findByTestId("lk-totp-regenerate-dialog");

    await regenerateWithPassword(user, dialog);
    await user.click(
      await within(dialog).findByRole("button", { name: "保存为 TXT" }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "没保存成功，请换个位置再试，或点「复制全部」",
      ),
    );
  });

  it("does not say anything when the save dialog is cancelled", async () => {
    const user = userEvent.setup();
    totpApi.saveRecoveryCodes.mockResolvedValue(null);
    renderRegenerate();
    const dialog = await screen.findByTestId("lk-totp-regenerate-dialog");

    await regenerateWithPassword(user, dialog);
    await user.click(
      await within(dialog).findByRole("button", { name: "保存为 TXT" }),
    );
    await waitFor(() =>
      expect(totpApi.saveRecoveryCodes).toHaveBeenCalledTimes(1),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("refreshes and closes when two-step verification was turned off elsewhere", async () => {
    const user = userEvent.setup();
    totpApi.regenerate.mockRejectedValue(relayError("TOTP_NOT_SETUP"));
    const { onClose } = renderRegenerate();
    const dialog = await screen.findByTestId("lk-totp-regenerate-dialog");

    await regenerateWithPassword(user, dialog);
    await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
    expect(toast.info).toHaveBeenCalledWith("两步验证还没有开启");
  });

  it("keeps the old codes and stays on the form when the password is wrong", async () => {
    const user = userEvent.setup();
    totpApi.regenerate.mockRejectedValue(relayError("PASSWORD_INCORRECT"));
    const { onClose } = renderRegenerate();
    const dialog = await screen.findByTestId("lk-totp-regenerate-dialog");

    await regenerateWithPassword(user, dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "密码不对",
    );
    expect(within(dialog).queryByRole("list", { name: "恢复码" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("refreshes and closes when the site switched two-step verification off", async () => {
    const user = userEvent.setup();
    totpApi.regenerate.mockRejectedValue(relayError("TOTP_NOT_ENABLED"));
    const { onClose } = renderRegenerate();
    const dialog = await screen.findByTestId("lk-totp-regenerate-dialog");

    await regenerateWithPassword(user, dialog);
    await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
    expect(toast.info).toHaveBeenCalledWith("站点没有开放两步验证");
  });
});
