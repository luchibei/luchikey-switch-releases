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
  groupModels: vi.fn(async (): Promise<string[]> => []),
}));
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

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
vi.mock("@/lib/toast", () => ({ toast }));

import { CreateKeyDialog } from "@/components/luchikey/keys/CreateKeyDialog";

const GROUPS: RelayGroup[] = [
  {
    id: 11,
    name: "GPT-特惠不降智",
    description: "日常高性价比通道",
    platform: "openai",
    rateMultiplier: 0.08,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: true,
  },
  {
    id: 12,
    name: "自用",
    description: "",
    platform: "openai",
    rateMultiplier: 0.06,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
  },
  {
    id: 13,
    name: "Claude 标准组",
    description: "原生 Claude 协议",
    platform: "anthropic",
    rateMultiplier: 0.2,
    subscriptionType: "standard",
    claudeCodeOnly: true,
    allowMessagesDispatch: false,
  },
  {
    id: 14,
    name: "Gemini 专属",
    description: "",
    platform: "gemini",
    rateMultiplier: 0.15,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
  },
  {
    id: 15,
    name: "GPT-Pro不降智(强制免费fast)",
    description: "",
    platform: "openai",
    rateMultiplier: 0.18,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: true,
  },
  {
    id: 16,
    name: "Grok API 渠道",
    description: "",
    platform: "grok",
    rateMultiplier: 0.3,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
  },
];

function renderDialog(
  groups: RelayGroup[] = GROUPS,
  initialGroupId?: number | null,
) {
  const onCreated = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <CreateKeyDialog
        open
        onOpenChange={onOpenChange}
        groups={groups}
        groupRates={{ 13: 0.1 }}
        initialGroupId={initialGroupId}
        onCreated={onCreated}
      />
    </QueryClientProvider>,
  );
  return { onCreated, onOpenChange };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.createKey.mockReset();
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("CreateKeyDialog UX", () => {
  it("filters embedded group cards by platform and search keyword (name, tool, rate)", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByTestId("lk-create-key-dialog");

    // 多个平台时展示全部+平台胶囊，搜索框因 >=6 个分组而出现
    expect(
      within(dialog).getByRole("button", { name: "全部 (6)" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("radio", { name: /GPT-特惠不降智/ }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("radio", { name: /Claude 标准组/ }),
    ).toBeInTheDocument();

    // 按平台筛选 Anthropic
    await user.click(within(dialog).getByRole("button", { name: "Anthropic" }));
    expect(
      within(dialog).getByRole("radio", { name: /Claude 标准组/ }),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("radio", { name: /GPT-特惠不降智/ }),
    ).toBeNull();

    // 切回全部并按工具名 / 倍率关键词搜索
    await user.click(within(dialog).getByRole("button", { name: "全部 (6)" }));
    const search = within(dialog).getByPlaceholderText(/搜索分组名/);
    await user.type(search, "0.06");
    expect(
      within(dialog).getByRole("radio", { name: /自用/ }),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("radio", { name: /GPT-特惠不降智/ }),
    ).toBeNull();
  });

  it("uses selected group name automatically when name is left blank", async () => {
    const user = userEvent.setup();
    relayAccountApi.createKey.mockResolvedValue({
      id: 99,
      key: "sk-auto-0099",
      name: "Claude 标准组",
      groupId: 13,
      groupIds: null,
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
      group: GROUPS[2],
    });

    const { onCreated } = renderDialog();
    const dialog = await screen.findByTestId("lk-create-key-dialog");

    await user.click(within(dialog).getByTestId("lk-group-option-13"));
    expect(within(dialog).getByText(/已选：Claude 标准组/)).toBeInTheDocument();

    // 未填写名称直接点击创建：自动沿用所选分组名
    await user.click(within(dialog).getByRole("button", { name: "创建" }));
    await waitFor(() =>
      expect(relayAccountApi.createKey).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Claude 标准组",
          groupId: 13,
          quota: null,
          expiresInDays: null,
        }),
      ),
    );
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("never offers an OpenAI service tier and sends no tier fields", async () => {
    const user = userEvent.setup();
    relayAccountApi.createKey.mockResolvedValue({
      id: 100,
      key: "sk-openai-0100",
      name: "我的电脑",
      groupId: 11,
      groupIds: null,
      status: "active",
      quota: 10,
      quotaUsed: 0,
      expiresAt: null,
      rateLimit5h: 0,
      usage5h: 0,
      reset5hAt: null,
      rateLimit1d: 0,
      usage1d: 0,
      rateLimit7d: 0,
      usage7d: 0,
      group: GROUPS[0],
    });

    renderDialog();
    const dialog = await screen.findByTestId("lk-create-key-dialog");

    // 选 Anthropic 组后展开更多选项，不应看到 OpenAI 档位选择
    await user.click(within(dialog).getByTestId("lk-group-option-13"));
    await user.click(within(dialog).getByRole("button", { name: /更多选项/ }));
    expect(within(dialog).queryByText("OpenAI 默认服务档位")).toBeNull();

    // 改选 OpenAI 组后仍不应显示 OpenAI 档位
    await user.click(within(dialog).getByTestId("lk-group-option-11"));
    expect(within(dialog).queryByText("OpenAI 默认服务档位")).toBeNull();

    // 点击快捷起名胶囊并填写额度
    await user.click(within(dialog).getByRole("button", { name: "我的电脑" }));
    await user.type(within(dialog).getByLabelText(/额度上限/), "10");

    await user.click(within(dialog).getByRole("button", { name: "创建" }));
    await waitFor(() =>
      expect(relayAccountApi.createKey).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "我的电脑",
          groupId: 11,
          quota: 10,
        }),
      ),
    );
    const payload = relayAccountApi.createKey.mock.calls[0]?.[0];
    expect(payload).not.toHaveProperty("openaiDefaultServiceTier");
    expect(payload).not.toHaveProperty("openaiDefaultFastMode");
  });

  it("capitalizes Grok, deduplicates platform pills case-insensitively, supports arrow navigation, and shows loading/empty states", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <CreateKeyDialog
          open
          onOpenChange={vi.fn()}
          groups={[]}
          groupsLoading
          onCreated={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const dialog = await screen.findByTestId("lk-create-key-dialog");
    expect(within(dialog).getByText("正在加载可用分组…")).toBeInTheDocument();

    rerender(
      <QueryClientProvider client={createTestQueryClient()}>
        <CreateKeyDialog
          open
          onOpenChange={vi.fn()}
          groups={[]}
          groupsLoading={false}
          onCreated={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(
      within(dialog).getByText("当前账号暂无可用分组，请先刷新或联系管理员"),
    ).toBeInTheDocument();

    const mixedCaseGroups: RelayGroup[] = [
      ...GROUPS,
      {
        id: 17,
        name: "Grok 大写测试",
        description: "",
        platform: "Grok",
        rateMultiplier: 0.4,
        subscriptionType: "standard",
        claudeCodeOnly: false,
        allowMessagesDispatch: false,
      },
    ];
    rerender(
      <QueryClientProvider client={createTestQueryClient()}>
        <CreateKeyDialog
          open
          onOpenChange={vi.fn()}
          groups={mixedCaseGroups}
          groupsLoading={false}
          onCreated={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const grokButtons = within(dialog).getAllByRole("button", {
      name: "Grok",
    });
    expect(grokButtons).toHaveLength(1);
    expect(within(dialog).queryByRole("button", { name: "grok" })).toBeNull();

    // 键盘方向键可在 radiogroup 中切换已选分组，并维持 roving tabIndex
    const radiogroup = within(dialog).getByRole("radiogroup");
    const firstRadio = within(radiogroup).getByTestId("lk-group-option-11");
    await user.click(firstRadio);
    expect(firstRadio).toHaveAttribute("aria-checked", "true");
    expect(firstRadio).toHaveAttribute("tabindex", "0");
    expect(
      within(radiogroup).getByTestId("lk-group-option-12"),
    ).toHaveAttribute("tabindex", "-1");
    await user.keyboard("{ArrowDown}");
    const secondRadio = within(radiogroup).getByTestId("lk-group-option-12");
    expect(secondRadio).toHaveAttribute("aria-checked", "true");
    expect(secondRadio).toHaveAttribute("tabindex", "0");
    expect(firstRadio).toHaveAttribute("tabindex", "-1");
  });

  it("locks group selection and inputs while createKey is in flight", async () => {
    const user = userEvent.setup();
    let resolveCreate!: () => void;
    relayAccountApi.createKey.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = () =>
            resolve({
              id: 999,
              key: "sk-locked",
              name: "锁定测试",
              groupId: 11,
              groupIds: [11],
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
            });
        }),
    );

    renderDialog();
    const dialog = await screen.findByTestId("lk-create-key-dialog");
    await user.click(within(dialog).getByTestId("lk-group-option-11"));
    await user.click(within(dialog).getByRole("button", { name: "创建" }));

    await waitFor(() => {
      expect(within(dialog).getByTestId("lk-group-option-11")).toBeDisabled();
      expect(within(dialog).getByLabelText("名称")).toBeDisabled();
    });

    resolveCreate();
    await waitFor(() => expect(relayAccountApi.createKey).toHaveBeenCalled());
  });

  it("selects the recommended group from a scenario and says which", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByTestId("lk-create-key-dialog");

    await user.click(
      within(dialog).getByRole("button", { name: "Claude Code" }),
    );
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      /已选：Claude 标准/,
    );
    expect(within(dialog).getByTestId("lk-group-option-13")).toHaveAttribute(
      "aria-checked",
      "true",
    );

    // 手动改选分组后，场景按钮取消选中
    await user.click(within(dialog).getByTestId("lk-group-option-11"));
    expect(
      within(dialog).getByRole("button", { name: "Claude Code" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("warns when no group can generate images", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByTestId("lk-create-key-dialog");

    await user.click(within(dialog).getByRole("button", { name: "生图" }));
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "现在没有能生图的分组",
    );
  });

  it("sends a custom key only when 自己指定 Key is checked", async () => {
    const user = userEvent.setup();
    relayAccountApi.createKey.mockResolvedValue({
      id: 101,
      key: "sk_custom_1234567890",
      name: "自定义",
      groupId: 11,
      groupIds: null,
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
      group: GROUPS[0],
    });
    renderDialog();
    const dialog = await screen.findByTestId("lk-create-key-dialog");

    await user.click(within(dialog).getByTestId("lk-group-option-11"));
    await user.click(within(dialog).getByRole("button", { name: /更多选项/ }));
    await user.click(within(dialog).getByLabelText("自己指定 Key"));
    await user.type(
      within(dialog).getByPlaceholderText(/至少 16 位/),
      "sk_custom_1234567890",
    );
    await user.click(within(dialog).getByRole("button", { name: "创建" }));

    await waitFor(() =>
      expect(relayAccountApi.createKey).toHaveBeenCalledWith(
        expect.objectContaining({
          customKey: "sk_custom_1234567890",
        }),
      ),
    );
  });

  it("explains API_KEY_EXISTS and keeps the form", async () => {
    const user = userEvent.setup();
    relayAccountApi.createKey.mockRejectedValue({
      kind: "conflict",
      reason: "API_KEY_EXISTS",
      message: "exists",
    });
    renderDialog();
    const dialog = await screen.findByTestId("lk-create-key-dialog");

    await user.click(within(dialog).getByTestId("lk-group-option-11"));
    await user.click(within(dialog).getByRole("button", { name: /更多选项/ }));
    await user.click(within(dialog).getByLabelText("自己指定 Key"));
    const input = within(dialog).getByPlaceholderText(/至少 16 位/);
    await user.type(input, "sk_custom_1234567890");
    await user.click(within(dialog).getByRole("button", { name: "创建" }));

    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent(/被占用/),
    );
    expect(input).toHaveFocus();
  });

  it("creates a key with concurrency, 5h/1d/7d limits and IP rules", async () => {
    const user = userEvent.setup();
    relayAccountApi.createKey.mockResolvedValue({
      id: 102,
      key: "sk-limits-102",
      name: "带限额",
      groupId: 11,
      groupIds: null,
      status: "active",
      quota: 0,
      quotaUsed: 0,
      expiresAt: null,
      rateLimit5h: 1.5,
      usage5h: 0,
      reset5hAt: null,
      rateLimit1d: 5,
      usage1d: 0,
      rateLimit7d: 20,
      usage7d: 0,
      group: GROUPS[0],
    });
    renderDialog();
    const dialog = await screen.findByTestId("lk-create-key-dialog");

    await user.click(within(dialog).getByTestId("lk-group-option-11"));
    await user.click(within(dialog).getByRole("button", { name: /更多选项/ }));
    await user.type(within(dialog).getByLabelText("并发上限"), "4");
    await user.type(within(dialog).getByLabelText("5 小时花费上限"), "1.5");
    await user.type(within(dialog).getByLabelText("1 天花费上限"), "5");
    await user.type(within(dialog).getByLabelText("7 天花费上限"), "20");
    await user.type(
      within(dialog).getByLabelText(/只允许这些 IP/),
      "203.0.113.8\n10.0.0.0/24",
    );
    await user.click(within(dialog).getByRole("button", { name: "创建" }));

    await waitFor(() =>
      expect(relayAccountApi.createKey).toHaveBeenCalledWith(
        expect.objectContaining({
          concurrencyLimit: 4,
          rateLimit5h: 1.5,
          rateLimit1d: 5,
          rateLimit7d: 20,
          ipWhitelist: ["203.0.113.8", "10.0.0.0/24"],
        }),
      ),
    );
  });

  it("points at a bad IP line before sending", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByTestId("lk-create-key-dialog");

    await user.click(within(dialog).getByTestId("lk-group-option-11"));
    await user.click(within(dialog).getByRole("button", { name: /更多选项/ }));
    const whitelist = within(dialog).getByLabelText(/只允许这些 IP/);
    await user.type(whitelist, "not-an-ip");
    await user.click(within(dialog).getByRole("button", { name: "创建" }));

    expect(whitelist).toHaveAttribute("aria-invalid", "true");
    expect(relayAccountApi.createKey).not.toHaveBeenCalled();
    await waitFor(() => expect(whitelist).toHaveFocus());
  });

  it("passes created key to onCreated, bounds GroupSelector height, avoids ApplyKeyStep flash on reopen, keeps allowedModels on scenario miss, and guards stale groupId", async () => {
    const user = userEvent.setup();
    keyEditApi.groupModels.mockResolvedValue(["gpt-5"]);
    const createdKey = {
      id: 201,
      key: "sk-created-0201",
      name: "Claude 标准组",
      groupId: 13,
      groupIds: null,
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
      group: GROUPS[2],
    };
    relayAccountApi.createKey.mockResolvedValue(createdKey);

    const onCreated = vi.fn();
    const client = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <CreateKeyDialog
          open
          onOpenChange={vi.fn()}
          groups={GROUPS}
          onCreated={onCreated}
        />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId("lk-create-key-dialog");
    expect(within(dialog).getByRole("radiogroup").className).toContain(
      "max-h-[240px]",
    );

    // Select group 11, pick model, then click missed scenario "生图": allowedModels must NOT be wiped
    await user.click(within(dialog).getByTestId("lk-group-option-11"));
    await user.click(within(dialog).getByRole("button", { name: /更多选项/ }));
    await user.click(await within(dialog).findByLabelText("gpt-5"));
    await user.click(within(dialog).getByRole("button", { name: "生图" }));
    expect(within(dialog).getByLabelText("gpt-5")).toBeChecked();

    // If selected group disappears from groups prop, submit becomes disabled
    rerender(
      <QueryClientProvider client={client}>
        <CreateKeyDialog
          open
          onOpenChange={vi.fn()}
          groups={GROUPS.filter((g) => g.id !== 11)}
          onCreated={onCreated}
        />
      </QueryClientProvider>,
    );
    expect(within(dialog).getByRole("button", { name: "创建" })).toBeDisabled();

    // Select group 13 and create -> onCreated receives the created key
    await user.click(within(dialog).getByTestId("lk-group-option-13"));
    await user.click(within(dialog).getByRole("button", { name: "创建" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(createdKey));
    expect(await screen.findByTestId("lk-apply-step-key")).toBeInTheDocument();

    // Close and reopen -> FormStep appears immediately (no ApplyKeyStep flash)
    rerender(
      <QueryClientProvider client={client}>
        <CreateKeyDialog
          open={false}
          onOpenChange={vi.fn()}
          groups={GROUPS}
          onCreated={onCreated}
        />
      </QueryClientProvider>,
    );
    rerender(
      <QueryClientProvider client={client}>
        <CreateKeyDialog
          open
          onOpenChange={vi.fn()}
          groups={GROUPS}
          onCreated={onCreated}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("lk-apply-step-key")).toBeNull();
    expect(screen.getByRole("button", { name: "创建" })).toBeInTheDocument();
  });
});
