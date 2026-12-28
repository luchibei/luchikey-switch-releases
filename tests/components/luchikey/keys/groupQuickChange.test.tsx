import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { KeyRow } from "@/components/luchikey/keys/KeyRow";

const keyEditApi = vi.hoisted(() => ({
  update: vi.fn(),
  groupModels: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/api/relayKeyEdit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayKeyEdit")>()),
  keyEditApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({ reportError: vi.fn() }),
  useRelayAccountActions: () => ({ reportError: vi.fn() }),
  useRelayErrorReporter: () =>
    (() => ({ reportError: vi.fn() }))().reportError ?? (() => {}),
}));

const claudeGroup: RelayGroup = {
  id: 3,
  name: "Claude 标准",
  description: "",
  platform: "anthropic",
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
};

const openaiGroup: RelayGroup = {
  id: 4,
  name: "GPT 通用",
  description: "",
  platform: "openai",
  rateMultiplier: 1.5,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
};

function makeKey(overrides: Partial<RelayApiKey> = {}): RelayApiKey {
  return {
    id: 1,
    key: "sk-test-0001",
    name: "我的电脑",
    groupId: 3,
    groupIds: [3],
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
    group: claudeGroup,
    ...overrides,
  };
}

function renderRow(
  apiKey: RelayApiKey,
  inUseBy: Array<"claude" | "codex" | "gemini"> = [],
  onRecover = vi.fn(),
  onEdit = vi.fn(),
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <KeyRow
        apiKey={apiKey}
        groups={[claudeGroup, openaiGroup]}
        usage={undefined}
        inUseBy={inUseBy}
        applying={null}
        compact={false}
        onUseFor={vi.fn()}
        onDelete={vi.fn()}
        onEdit={onEdit}
        onShowUsage={vi.fn()}
        onToggleStatus={vi.fn()}
        onRecover={onRecover}
      />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  keyEditApi.update.mockReset().mockResolvedValue(undefined);
  keyEditApi.groupModels.mockReset().mockResolvedValue([]);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("GroupQuickChange and card Edit button", () => {
  it("changes a single-group key's group from the card and sends groupId with groupIds=[new]", async () => {
    const user = userEvent.setup();
    renderRow(makeKey());

    await user.click(
      screen.getByRole("button", { name: "更换「我的电脑」的分组" }),
    );
    await user.click(screen.getByTestId("lk-group-option-4"));
    await user.click(screen.getByRole("button", { name: "换分组" }));

    await waitFor(() =>
      expect(keyEditApi.update).toHaveBeenCalledWith(1, {
        groupId: 4,
        groupIds: [4],
      }),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "已把「我的电脑」换到「GPT 通用」",
    );
  });

  it("warns when a tool using the key loses support", async () => {
    const user = userEvent.setup();
    renderRow(makeKey(), ["claude"]);

    await user.click(
      screen.getByRole("button", { name: "更换「我的电脑」的分组" }),
    );
    await user.click(screen.getByTestId("lk-group-option-4"));
    expect(screen.getByText(/用不了这把 Key/)).toBeInTheDocument();
  });

  it("opens the edit dialog on the group for a multi-group key", async () => {
    const user = userEvent.setup();
    const onRecover = vi.fn();
    renderRow(makeKey({ groupIds: [3, 4] }), [], onRecover);

    await user.click(
      screen.getByRole("button", { name: "更换「我的电脑」的分组" }),
    );
    expect(onRecover).toHaveBeenCalledWith("group");
  });

  it("keeps studio-managed keys' group as plain text", () => {
    renderRow(makeKey({ name: "luchikey-default-image" }));
    expect(screen.queryByRole("button", { name: /更换.*的分组/ })).toBeNull();
  });

  it("shows 编辑 on the card", () => {
    renderRow(makeKey());
    const card = screen.getByTestId("lk-key-1");
    expect(
      within(card).getByRole("button", { name: "编辑" }),
    ).toBeInTheDocument();
  });

  it("detects incompatible allowedModels on target group and lets user open EditKeyDialog", async () => {
    keyEditApi.groupModels.mockResolvedValue(["gpt-5"]);
    const user = userEvent.setup();
    const onEdit = vi.fn();
    renderRow(
      {
        ...makeKey(),
        allowedModels: ["claude-sonnet-4-6"],
      } as RelayApiKey,
      [],
      vi.fn(),
      onEdit,
    );

    await user.click(
      screen.getByRole("button", { name: "更换「我的电脑」的分组" }),
    );
    await user.click(screen.getByTestId("lk-group-option-4"));

    expect(
      await screen.findByTestId("lk-group-quick-models-conflict"),
    ).toHaveTextContent(/1 个白名单模型不在目标分组中/);

    await user.click(screen.getByRole("button", { name: "去编辑…" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.queryByTestId("lk-group-option-4")).toBeNull(),
    );
  });

  it("detects incompatible allowedModels on target group and clears allowedModels when confirmed", async () => {
    keyEditApi.groupModels.mockResolvedValue(["gpt-5"]);
    const user = userEvent.setup();
    renderRow(
      {
        ...makeKey(),
        allowedModels: ["claude-sonnet-4-6"],
      } as RelayApiKey,
      [],
      vi.fn(),
      vi.fn(),
    );

    await user.click(
      screen.getByRole("button", { name: "更换「我的电脑」的分组" }),
    );
    await user.click(await screen.findByTestId("lk-group-option-4"));
    await screen.findByTestId("lk-group-quick-models-conflict");
    await user.click(screen.getByRole("button", { name: "清空模型并换分组" }));

    await waitFor(() =>
      expect(keyEditApi.update).toHaveBeenCalledWith(1, {
        groupId: 4,
        groupIds: [4],
        allowedModels: [],
      }),
    );
  });
});
