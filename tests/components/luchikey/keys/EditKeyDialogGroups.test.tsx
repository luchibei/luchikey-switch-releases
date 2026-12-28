import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const keyEditApi = vi.hoisted(() => ({ detail: vi.fn(), update: vi.fn() }));
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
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
vi.mock("@/lib/toast", () => ({ toast }));

import { EditKeyDialog } from "@/components/luchikey/keys/EditKeyDialog";

const group = (id: number, name: string, platform: string): RelayGroup => ({
  id,
  name,
  description: "",
  platform,
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
});
const GROUPS = [
  group(3, "Claude 标准", "anthropic"),
  group(5, "GPT 标准", "openai"),
];

const KEY: RelayApiKey = {
  id: 5,
  key: "sk-test",
  name: "我的电脑",
  groupId: 3,
  groupIds: [3, 99],
  status: "active",
  quota: 0,
  quotaUsed: 0,
  expiresAt: null,
  rateLimit5h: 0,
  usage5h: 0,
  reset5hAt: null,
  rateLimit1d: 0,
  usage1d: 0,
  rateLimit7d: 0,
  usage7d: 0,
  group: null,
};

function renderDialog() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <EditKeyDialog
        apiKey={KEY}
        groups={GROUPS}
        inUseBy={[]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  // 分组 99 已经停用（不在能用的分组里）
  keyEditApi.detail.mockReset().mockResolvedValue({
    ipWhitelist: [],
    ipBlacklist: [],
    concurrencyLimit: 0,
    groupId: 3,
    groupIds: [3, 99],
  });
  keyEditApi.update.mockReset().mockResolvedValue(undefined);
  account.reportError.mockReset();
  toast.success.mockReset();
});

describe("EditKeyDialog other groups", () => {
  it("only asks to remove a stopped group when the groups change", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByTestId("lk-edit-key-dialog");
    expect(
      await within(dialog).findByText("分组 #99（已停用或无权使用）"),
    ).toBeInTheDocument();

    // 加一个分组：停用的那个还在，先不让保存
    await user.click(
      within(dialog).getByRole("checkbox", { name: /GPT 标准/ }),
    );
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "有分组已停用或你没有权限用了，去掉它才能保存",
    );
    expect(keyEditApi.update).not.toHaveBeenCalled();

    // 去掉停用的：主分组排第一，加上新选的
    await user.click(
      within(dialog).getByRole("button", {
        name: "去掉「分组 #99（已停用或无权使用）」",
      }),
    );
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(keyEditApi.update).toHaveBeenCalledWith(5, {
        groupId: 3,
        groupIds: [3, 5],
      }),
    );
  });

  it("points at a main group that is no longer available", async () => {
    keyEditApi.detail.mockResolvedValue({
      ipWhitelist: [],
      ipBlacklist: [],
      concurrencyLimit: 0,
      groupId: 42,
      groupIds: [42],
    });
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByTestId("lk-edit-key-dialog");
    expect(
      await within(dialog).findByText(
        "主分组 #42 已停用或你没有权限用了，请换一个",
      ),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("checkbox", { name: /GPT 标准/ }),
    );
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "主分组 #42 已停用或你没有权限用了，请换一个",
    );
    expect(keyEditApi.update).not.toHaveBeenCalled();
  });

  it("saves other changes without touching the groups", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByTestId("lk-edit-key-dialog");
    const name = await within(dialog).findByLabelText("名称");
    await user.clear(name);
    await user.type(name, "办公室");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(keyEditApi.update).toHaveBeenCalledWith(5, { name: "办公室" }),
    );
  });

  it("embeds GroupSelector for the primary group without any tier switch", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByTestId("lk-edit-key-dialog");
    await within(dialog).findByLabelText("名称");

    // 初始主分组为 anthropic (#3)，展开更多设置时不应显示 OpenAI 档位
    await user.click(within(dialog).getByRole("button", { name: /更多设置/ }));
    expect(within(dialog).queryByText("OpenAI 默认服务档位")).toBeNull();

    // 切换主分组到 OpenAI (#5) 后同样不显示 OpenAI 档位
    await user.click(within(dialog).getByTestId("lk-group-option-5"));
    expect(within(dialog).queryByText("OpenAI 默认服务档位")).toBeNull();
  });
});
