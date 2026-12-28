import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey } from "@/lib/api/relayAccount";

const checkRelayKeyMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/luchikey/relay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/luchikey/relay")>()),
  checkRelayKey: checkRelayKeyMock,
}));

vi.mock("@/lib/toast", () => ({
  toast: toastMock,
}));

import { ToolCardDetails } from "@/components/luchikey/home/ToolCardDetails";

function makeKey(overrides: Partial<RelayApiKey> = {}): RelayApiKey {
  return {
    id: 42,
    key: "sk-test-key-0123456789",
    name: "Codex Dev",
    groupId: 1,
    groupIds: [1],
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
    ...overrides,
  };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  checkRelayKeyMock.mockReset();
  toastMock.success.mockReset();
  toastMock.warning.mockReset();
  toastMock.error.mockReset();
});

describe("ToolCardDetails Wave 2 fixes (UX-03, P1-17, M1-07, UX-08)", () => {
  it("detects time-expired key even when backend status is still 'active' and offers instant 1-click swap", async () => {
    const user = userEvent.setup();
    const onUseMine = vi.fn();
    const onFixKey = vi.fn();

    render(
      <ToolCardDetails
        appId="codex"
        mode="relay"
        configuredKey="sk-test-key-0123456789"
        accountKey={makeKey({
          status: "active",
          expiresAt: "2020-01-01T00:00:00Z",
        })}
        keyNotYours={false}
        model="gpt-6.2-sol"
        onUseMine={onUseMine}
        onFixKey={onFixKey}
      />,
    );

    const problemRow = screen.getByTestId("lk-tool-key-problem");
    expect(problemRow).toHaveTextContent("已过期");
    await user.click(screen.getByTestId("lk-tool-swap-key"));
    expect(onUseMine).toHaveBeenCalledTimes(1);
    expect(onFixKey).not.toHaveBeenCalled();
  });

  it("offers inline 1-click re-enable alongside swap key when key status is inactive", async () => {
    const user = userEvent.setup();
    const inactiveKey = makeKey({ status: "inactive" });
    const onReenableKey = vi.fn();

    render(
      <ToolCardDetails
        appId="claude"
        mode="relay"
        configuredKey={inactiveKey.key}
        accountKey={inactiveKey}
        keyNotYours={false}
        model={undefined}
        onUseMine={vi.fn()}
        onReenableKey={onReenableKey}
        onFixKey={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId("lk-tool-reenable-key"));
    expect(onReenableKey).toHaveBeenCalledWith(inactiveKey);
  });

  it("warns instead of green OK when connection succeeds on a $0 balance account without active subscription (M1-07)", async () => {
    const user = userEvent.setup();
    const onTopUp = vi.fn();
    checkRelayKeyMock.mockResolvedValueOnce({
      status: "ok",
      apps: ["codex"],
      models: { codex: "gpt-6.2-sol" },
      catalog: { codex: ["gpt-6.2-sol"], gemini: [] },
      chatModelCount: 3,
    });

    render(
      <ToolCardDetails
        appId="codex"
        mode="relay"
        configuredKey="sk-test-key-0123456789"
        accountKey={makeKey()}
        keyNotYours={false}
        model="gpt-6.2-sol"
        accountBalance={0}
        hasActiveSubscription={false}
        onTopUp={onTopUp}
        onFixKey={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "测试连通性" }));

    const resultPill = await screen.findByTestId("lk-tool-connection-result");
    expect(resultPill).toHaveTextContent("余额不足");
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
    expect(toastMock.success).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("lk-tool-connection-topup"));
    expect(onTopUp).toHaveBeenCalledTimes(1);
  });

  it("sanitizes raw backend errors and exposes inline swap-key action on 403 rejected connection test (UX-08/M1-07)", async () => {
    const user = userEvent.setup();
    const onUseMine = vi.fn();
    checkRelayKeyMock.mockResolvedValueOnce({
      status: "rejected",
      httpStatus: 403,
      message: "HTTP 403 Forbidden: raw upstream detail",
    });

    render(
      <ToolCardDetails
        appId="codex"
        mode="relay"
        configuredKey="sk-test-key-0123456789"
        accountKey={makeKey()}
        keyNotYours={false}
        model="gpt-6.2-sol"
        onUseMine={onUseMine}
        onFixKey={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "测试连通性" }));

    const resultPill = await screen.findByTestId("lk-tool-connection-result");
    expect(resultPill).toHaveTextContent("HTTP 403");
    expect(resultPill).not.toHaveTextContent("raw upstream detail");
    expect(resultPill).toHaveAttribute(
      "title",
      "HTTP 403 Forbidden: raw upstream detail",
    );

    await user.click(screen.getByTestId("lk-tool-connection-swap-key"));
    await waitFor(() => expect(onUseMine).toHaveBeenCalledTimes(1));
  });

  it("localizes 'disabled' key status as 已停用 and exposes 1-click re-enable", async () => {
    const user = userEvent.setup();
    const disabledKey = makeKey({ status: "disabled" });
    const onReenableKey = vi.fn();

    render(
      <ToolCardDetails
        appId="claude"
        mode="relay"
        configuredKey={disabledKey.key}
        accountKey={disabledKey}
        keyNotYours={false}
        model={undefined}
        onUseMine={vi.fn()}
        onReenableKey={onReenableKey}
        onFixKey={vi.fn()}
      />,
    );

    const problemRow = screen.getByTestId("lk-tool-key-problem");
    expect(problemRow).toHaveTextContent("已停用");
    expect(problemRow).not.toHaveTextContent("disabled");
    await user.click(screen.getByTestId("lk-tool-reenable-key"));
    expect(onReenableKey).toHaveBeenCalledWith(disabledKey);
  });

  it("exposes full Codex cross-group image fallback text in title and wraps with line-clamp-2", () => {
    render(
      <ToolCardDetails
        appId="codex"
        mode="relay"
        configuredKey="sk-test-key-0123456789"
        accountKey={makeKey()}
        keyNotYours={false}
        model="gpt-6.2-sol"
        codexImageEnabled
        codexGroupImageSupport
        codexImageFallbackGroupName="GPT原生生图"
        codexImageFallbackPrice={0.15}
        onToggleCodexImage={vi.fn()}
        onFixKey={vi.fn()}
      />,
    );

    const fullText = "跨分组生图：GPT原生生图（$0.15/次）";
    const hint = screen.getByText(fullText);
    expect(hint).toHaveAttribute("title", fullText);
    expect(hint.className).toContain("line-clamp-2");
    expect(hint.className).not.toContain("truncate");
  });

  it.each([
    ["official", "当前使用官方账号，可随时切回中转站"],
    ["other", "当前使用第三方配置，可一键切回中转站"],
    ["none", "点击下方按钮，一键配置中转站开始使用"],
  ] as const)(
    "renders a lightweight 1-line status hint for installed CLI in %s mode",
    (mode, expectedText) => {
      render(
        <ToolCardDetails
          appId="codex"
          mode={mode}
          accountKey={undefined}
          keyNotYours={false}
          model={undefined}
          cliInstalled
          onFixKey={vi.fn()}
        />,
      );

      const hint = screen.getByTestId("lk-tool-mode-hint");
      expect(hint).toHaveTextContent(expectedText);
      expect(hint).toHaveAttribute("title", expectedText);
    },
  );

  it("hides mode status hint when CLI is not installed and shows missing CLI badge instead", () => {
    render(
      <ToolCardDetails
        appId="codex"
        mode="official"
        accountKey={undefined}
        keyNotYours={false}
        model={undefined}
        cliInstalled={false}
        onFixKey={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("lk-tool-mode-hint")).toBeNull();
    expect(screen.getByText("未检测到本机 CLI")).toBeInTheDocument();
  });

  it("keeps inline StatusPill without duplicate success toast on ok connection test (A7)", async () => {
    const user = userEvent.setup();
    checkRelayKeyMock.mockResolvedValueOnce({
      status: "ok",
      apps: ["codex"],
      models: { codex: "gpt-6.2-sol" },
      catalog: { codex: ["gpt-6.2-sol"], gemini: [] },
      chatModelCount: 4,
    });

    render(
      <ToolCardDetails
        appId="codex"
        mode="relay"
        configuredKey="sk-test-key-0123456789"
        accountKey={makeKey()}
        keyNotYours={false}
        model="gpt-6.2-sol"
        accountBalance={12}
        onFixKey={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "测试连通性" }));
    const resultPill = await screen.findByTestId("lk-tool-connection-result");
    expect(resultPill).toHaveTextContent(/连通正常（4 个模型/);
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});
