import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";

const relayAccountApi = vi.hoisted(() => ({ testKey: vi.fn() }));
const applyRelayKeyMock = vi.hoisted(() => vi.fn(async () => []));
const copySecret = vi.hoisted(() => vi.fn(async () => undefined));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/luchikey/secretClipboard", () => ({ copySecret }));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/components/luchikey/useRelayActions", () => ({
  useApplyRelayKey: () => applyRelayKeyMock,
}));

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ApplyKeyStep } from "@/components/luchikey/keys/ApplyKeyStep";

const group: RelayGroup = {
  id: 3,
  name: "Claude",
  description: "",
  platform: "anthropic",
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
};
const created: RelayApiKey = {
  id: 12,
  key: "sk-test-fixture-new-0012",
  name: "新电脑",
  groupId: 3,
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
  group,
};

/** 第二步只在新建对话框里出现：标题要在对话框里 */
function renderStep() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <Dialog open>
        <DialogContent>
          <ApplyKeyStep apiKey={created} groups={[group]} onDone={vi.fn()} />
        </DialogContent>
      </Dialog>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.testKey.mockReset();
  applyRelayKeyMock.mockReset().mockResolvedValue([]);
  copySecret.mockClear();
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("ApplyKeyStep quick actions", () => {
  it("copies the new key without the clipboard history", async () => {
    const user = userEvent.setup();
    renderStep();
    await user.click(screen.getByRole("button", { name: "复制 Key" }));
    await waitFor(() => expect(copySecret).toHaveBeenCalledWith(created.key));
    expect(toast.success).toHaveBeenCalled();
  });

  it("tests the new key and shows the result in place", async () => {
    const user = userEvent.setup();
    relayAccountApi.testKey.mockResolvedValue({
      ok: false,
      status: 401,
      latencyMs: 20,
      errorKind: "unauthorized",
      reason: "API_KEY_DISABLED",
    });
    renderStep();
    await user.click(screen.getByRole("button", { name: "测试连接" }));
    expect(relayAccountApi.testKey).toHaveBeenCalledWith(12);
    const result = await screen.findByTestId("lk-key-test-12");
    await waitFor(() =>
      expect(result).toHaveTextContent("连接失败：Key 已停用（HTTP 401）"),
    );
    expect(
      screen.getByRole("button", { name: /联系客服/ }),
    ).toBeInTheDocument();
  });

  it("shows a pass as a connection check only", async () => {
    const user = userEvent.setup();
    relayAccountApi.testKey.mockResolvedValue({
      ok: true,
      status: 200,
      latencyMs: 88,
      modelCount: 3,
    });
    renderStep();
    await user.click(screen.getByRole("button", { name: "测试连接" }));
    const result = await screen.findByTestId("lk-key-test-12");
    await waitFor(() =>
      expect(result).toHaveTextContent("连接正常 · 延迟 88 ms · 可用模型 3 个"),
    );
    expect(result).toHaveTextContent("不检查余额和额度");
  });

  it("shows the new key masked and reveals it on request", async () => {
    const user = userEvent.setup();
    renderStep();
    const keyEl = screen.getByTestId("lk-apply-step-key");
    expect(keyEl).not.toHaveTextContent(created.key);
    await user.click(screen.getByRole("button", { name: "显示完整 Key" }));
    expect(keyEl).toHaveTextContent(created.key);
  });

  it("offers 在其他软件中使用 and makes it the main action when no tool fits", async () => {
    const user = userEvent.setup();
    const onUseElsewhere = vi.fn();
    const apiOnlyGroup: RelayGroup = { ...group, id: 9, platform: "grok" };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <Dialog open>
          <DialogContent>
            <ApplyKeyStep
              apiKey={{ ...created, groupId: 9, group: apiOnlyGroup }}
              groups={[apiOnlyGroup]}
              onUseElsewhere={onUseElsewhere}
              onDone={vi.fn()}
            />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    );
    expect(
      screen.getByText(
        /不能用于 Claude Desktop、Claude Code、Codex、Gemini CLI/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "完成" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "在其他软件中使用" }));
    expect(onUseElsewhere).toHaveBeenCalledWith(
      expect.objectContaining({ id: created.id }),
    );
  });

  it("suppresses post-unmount state updates and toasts when apply resolves/rejects after unmount", async () => {
    const user = userEvent.setup();
    let rejectApply!: (err: Error) => void;
    applyRelayKeyMock.mockReturnValue(
      new Promise((_, reject) => {
        rejectApply = reject;
      }),
    );
    const onDone = vi.fn();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <Dialog open>
          <DialogContent>
            <ApplyKeyStep apiKey={created} groups={[group]} onDone={onDone} />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole("button", { name: "用于选中的工具" }));
    unmount();
    rejectApply(new Error("after unmount"));
    await Promise.resolve();
    expect(toast.error).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });
});
