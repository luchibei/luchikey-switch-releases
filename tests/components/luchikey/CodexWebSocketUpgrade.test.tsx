import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { ToolCardDetails } from "@/components/luchikey/home/ToolCardDetails";
import { useUpgradeCodexWebSocket } from "@/components/luchikey/useRelayActions";
import { proxyKeys } from "@/lib/query/proxy";
import type { CodexWebSocketState } from "@/types/proxy";
import { server } from "../../msw/server";
import { createTestQueryClient } from "../../utils/testQueryClient";

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({
  toast,
  showScopedSuccess: (_app: string, msg: string, opts?: unknown) =>
    toast.success(msg, opts),
}));

beforeAll(async () => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  await i18n.changeLanguage("zh");
});

const UPGRADE = "http://tauri.local/upgrade_codex_websocket";

function details(
  codexWebSocket: CodexWebSocketState | undefined,
  extra: Partial<Parameters<typeof ToolCardDetails>[0]> = {},
) {
  return (
    <ToolCardDetails
      appId="codex"
      mode="relay"
      accountKey={undefined}
      keyNotYours={false}
      model="gpt-5.4"
      appMode="direct"
      codexWebSocket={codexWebSocket}
      onUpgradeCodexWebSocket={() => {}}
      onFixKey={() => {}}
      {...extra}
    />
  );
}

describe("Codex WebSocket upgrade on the tool card", () => {
  it("offers the upgrade only for an old direct config", async () => {
    const onUpgrade = vi.fn();
    const { rerender } = render(
      details("upgradable", { onUpgradeCodexWebSocket: onUpgrade }),
    );
    expect(screen.queryByTestId("lk-codex-ws-badge")).toBeNull();
    await userEvent.click(screen.getByTestId("lk-codex-ws-upgrade"));
    expect(onUpgrade).toHaveBeenCalledTimes(1);

    rerender(details("upgradable", { upgradingCodexWebSocket: true }));
    expect(screen.getByTestId("lk-codex-ws-upgrade")).toBeDisabled();

    // 这个网络拦 WebSocket、应用自己关掉的：入口照样留着
    rerender(details("blocked", { onUpgradeCodexWebSocket: onUpgrade }));
    expect(screen.getByTestId("lk-codex-ws-upgrade")).toBeEnabled();

    for (const state of ["on", "off", "notApplicable", undefined] as const) {
      rerender(details(state));
      expect(screen.queryByTestId("lk-codex-ws-upgrade")).toBeNull();
      expect(screen.queryByTestId("lk-codex-ws-badge") !== null).toBe(
        state === "on",
      );
    }
    // 切在官方账号时不提示
    rerender(details("upgradable", { mode: "official" }));
    expect(screen.queryByTestId("lk-codex-ws-upgrade")).toBeNull();
  });
});

describe("useUpgradeCodexWebSocket", () => {
  beforeEach(() => {
    Object.values(toast).forEach((fn) => fn.mockClear());
  });

  function setup() {
    const queryClient = createTestQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useUpgradeCodexWebSocket(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
    return { result, invalidate };
  }

  it.each([
    [{ status: "upgraded", latencyMs: 120 }, "success"],
    [{ status: "kept", reason: "10 秒内没有回应" }, "warning"],
    [{ status: "unneeded" }, "info"],
  ] as const)("reports %o and re-reads the state", async (reply, kind) => {
    server.use(http.post(UPGRADE, () => HttpResponse.json(reply)));
    const { result, invalidate } = setup();
    let status: string | undefined;
    await act(async () => {
      status = await result.current.upgrade();
    });
    expect(status).toBe(reply.status);
    expect(toast[kind]).toHaveBeenCalledTimes(1);
    if (reply.status === "kept") {
      expect(toast.warning.mock.calls[0][1]).toMatchObject({
        description: reply.reason,
      });
    }
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: proxyKeys.codexWebSocket,
    });
    expect(result.current.upgrading).toBe(false);
  });

  it("ignores a second click while testing and recovers from an error", async () => {
    let calls = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(UPGRADE, async () => {
        calls += 1;
        await gate;
        return HttpResponse.text("config.toml 无法解析", { status: 500 });
      }),
    );
    const { result } = setup();
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.upgrade();
      void result.current.upgrade();
    });
    await waitFor(() => expect(result.current.upgrading).toBe(true));
    release();
    await act(async () => {
      expect(await first).toBeUndefined();
    });
    expect(calls).toBe(1);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error.mock.calls[0][0]).toContain("config.toml 无法解析");
    expect(result.current.upgrading).toBe(false);
  });
});
