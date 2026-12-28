import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayGroup } from "@/lib/api/relayAccount";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({
  createKey: vi.fn(),
}));
const keyEditApi = vi.hoisted(() => ({
  detail: vi.fn(),
  update: vi.fn(),
  groupModels: vi.fn(async () => []),
}));
const account = vi.hoisted(() => ({ reportError: vi.fn() }));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayKeyEdit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayKeyEdit")>()),
  keyEditApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { CreateKeyDialog } from "@/components/luchikey/keys/CreateKeyDialog";

const group = (id: number, name: string): RelayGroup => ({
  id,
  name,
  description: "",
  platform: "openai",
  rateMultiplier: 0.1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
});

const GROUPS: RelayGroup[] = [group(11, "日常组"), group(12, "备用组")];

function renderDialog(groups: RelayGroup[] = GROUPS) {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <CreateKeyDialog
        open
        onOpenChange={vi.fn()}
        groups={groups}
        onCreated={vi.fn()}
      />
    </QueryClientProvider>,
  );
  return screen.findByTestId("lk-create-key-dialog");
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.createKey.mockReset();
  account.reportError.mockReset();
});

describe("CreateKeyDialog errors", () => {
  it("keeps 创建 disabled until a group is picked", async () => {
    const user = userEvent.setup();
    const dialog = await renderDialog();
    const submit = within(dialog).getByRole("button", { name: "创建" });
    expect(submit).toBeDisabled();
    await user.click(within(dialog).getByTestId("lk-group-option-11"));
    expect(submit).toBeEnabled();
  });

  it("shows quota and expiry errors under their boxes, opens the panel and focuses the first bad box", async () => {
    const user = userEvent.setup();
    const dialog = await renderDialog();
    await user.click(within(dialog).getByTestId("lk-group-option-11"));
    const more = within(dialog).getByRole("button", { name: /更多选项/ });
    await user.click(more);
    await user.type(within(dialog).getByLabelText(/额度上限/), "abc");
    await user.click(within(dialog).getByRole("button", { name: "自定义" }));
    await user.type(
      within(dialog).getByLabelText("有效期"),
      "2020-01-01T00:00",
    );
    // 收起面板再提交：出错的框不能藏在收起的面板里
    await user.click(more);
    expect(within(dialog).queryByLabelText(/额度上限/)).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "创建" }));

    const quota = await within(dialog).findByLabelText(/额度上限/);
    const expiry = within(dialog).getByLabelText("有效期");
    expect(quota).toHaveAttribute("aria-invalid", "true");
    expect(quota).toHaveAccessibleDescription(
      "额度要填 0 到 1,000,000 之间的数字",
    );
    expect(expiry).toHaveAttribute("aria-invalid", "true");
    expect(expiry).toHaveAccessibleDescription("到期时间要晚于现在");
    await waitFor(() => expect(quota).toHaveFocus());
    expect(relayAccountApi.createKey).not.toHaveBeenCalled();
    // 只属于某个框的出错不进整张表单的提示
    expect(within(dialog).queryByRole("alert")).toBeNull();

    // 改哪个框就清掉哪个框的出错
    await user.clear(quota);
    await user.type(quota, "5");
    expect(quota).not.toHaveAttribute("aria-invalid");
    expect(quota).not.toHaveAccessibleDescription();
    expect(expiry).toHaveAttribute("aria-invalid", "true");

    await user.click(within(dialog).getByRole("button", { name: "30 天" }));
    // 一直不回：只看提交出去的值，不进入建好以后的下一步
    relayAccountApi.createKey.mockReturnValue(new Promise(() => {}));
    await user.click(within(dialog).getByRole("button", { name: "创建" }));
    await waitFor(() =>
      expect(relayAccountApi.createKey).toHaveBeenCalledWith(
        expect.objectContaining({ quota: 5, expiresInDays: 30 }),
      ),
    );
  });

  it("puts a missing name under the name box when the group has no name to borrow", async () => {
    const user = userEvent.setup();
    // 只有一个分组时自动选上；分组名是空白，名称框也空着
    const dialog = await renderDialog([group(21, "  ")]);
    await user.click(within(dialog).getByRole("button", { name: "创建" }));

    const name = within(dialog).getByLabelText("名称");
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name).toHaveAccessibleDescription("请填写名称");
    await waitFor(() => expect(name).toHaveFocus());
    expect(relayAccountApi.createKey).not.toHaveBeenCalled();

    await user.type(name, "我的电脑");
    expect(name).not.toHaveAttribute("aria-invalid");
  });

  it("shows a failed create right above the buttons, outside the scrolling body", async () => {
    const user = userEvent.setup();
    relayAccountApi.createKey.mockRejectedValue(new Error("boom"));
    const dialog = await renderDialog();
    await user.click(within(dialog).getByTestId("lk-group-option-11"));
    const submit = within(dialog).getByRole("button", { name: "创建" });
    await user.click(submit);

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(/创建失败/);
    // 不在会滚动的正文里：按钮旁边一眼看得到
    expect(alert.closest(".overflow-y-auto")).toBeNull();
    expect(
      alert.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(account.reportError).toHaveBeenCalledTimes(1);
  });
});
