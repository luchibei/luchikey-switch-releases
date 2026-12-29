import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GrokBuildDesktopAccountSection } from "@/components/settings/auth/GrokBuildDesktopAccountSection";
import { createTestQueryClient } from "../utils/testQueryClient";

const mocks = vi.hoisted(() => ({
  useManagedAuth: vi.fn(),
  liveState: vi.fn(),
  desktopStatus: vi.fn(),
  importCurrent: vi.fn(),
  prepareNewLogin: vi.fn(),
  openApp: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/components/providers/forms/hooks/useManagedAuth", () => ({
  useManagedAuth: mocks.useManagedAuth,
}));
vi.mock("@/components/providers/forms/hooks/useManagedAccountUsers", () => ({
  useManagedAccountUsers: () => () => [],
}));
vi.mock("@/lib/api", () => ({
  settingsApi: {
    get: vi.fn(),
    getGrokBuildDesktopStatus: mocks.desktopStatus,
  },
  authApi: {
    grokbuildDesktopAccountLiveState: mocks.liveState,
    grokbuildDesktopAccountImportCurrent: mocks.importCurrent,
    grokbuildDesktopAccountPrepareNewLogin: mocks.prepareNewLogin,
    grokbuildDesktopAccountOpenApp: mocks.openApp,
  },
}));
vi.mock("@/lib/toast", () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));

describe("GrokBuildDesktopAccountSection", () => {
  const setDefaultAccount = vi.fn();
  const removeAccount = vi.fn();
  const refetchStatus = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.openApp.mockResolvedValue(undefined);
    mocks.desktopStatus.mockResolvedValue({ supported: true, installed: true });
    mocks.useManagedAuth.mockReturnValue({
      accounts: [
        {
          id: "grok|user_1",
          provider: "grokbuild_desktop_account",
          login: "alice@example.com",
          avatar_url: null,
          authenticated_at: 1700000000,
          is_default: true,
          github_domain: "grokbuild-desktop",
          requires_reauth: false,
          plan: "plus",
        },
        {
          id: "grok|user_2",
          provider: "grokbuild_desktop_account",
          login: "bob@example.com",
          avatar_url: null,
          authenticated_at: 1700000100,
          is_default: false,
          github_domain: "grokbuild-desktop",
          requires_reauth: false,
          plan: "pro",
        },
      ],
      defaultAccountId: "grok|user_1",
      isStatusSuccess: true,
      isStatusError: false,
      isRemovingAccount: false,
      isSettingDefaultAccount: false,
      setDefaultAccount,
      removeAccount,
      refetchStatus,
    });
  });

  function renderSection() {
    const client = createTestQueryClient();
    return render(
      <QueryClientProvider client={client}>
        <GrokBuildDesktopAccountSection />
      </QueryClientProvider>,
    );
  }

  it("says so when the desktop app isn't on this computer", async () => {
    mocks.liveState.mockResolvedValue({ running: false, signedIn: false });
    mocks.desktopStatus.mockResolvedValue({
      supported: true,
      installed: false,
    });
    const title = "未检测到 Grok Build Desktop";

    // 有收录过的账号时不提示：可能只是装在了别处
    const { unmount } = renderSection();
    await waitFor(() => expect(mocks.desktopStatus).toHaveBeenCalled());
    await screen.findByText("alice@example.com");
    expect(screen.queryByText(title)).toBeNull();
    unmount();

    mocks.useManagedAuth.mockReturnValue({
      ...mocks.useManagedAuth(),
      accounts: [],
      defaultAccountId: null,
    });
    renderSection();
    expect(await screen.findByText(title)).toBeInTheDocument();
  });

  it("blocks switching and shows manual-close prompt when Desktop is running", async () => {
    mocks.liveState.mockResolvedValue({
      running: true,
      signedIn: true,
      recognized: true,
      imported: true,
      currentAccountId: "grok|user_1",
      uncollectedLogin: null,
      plan: "plus",
    });

    const user = userEvent.setup();
    renderSection();

    await waitFor(() =>
      expect(
        screen.getByText("Grok Build Desktop 正在运行"),
      ).toBeInTheDocument(),
    );
    expect(screen.getByText("alice@example.com")).toBeInTheDocument();
    expect(screen.getByText("bob@example.com")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "bob@example.com 的更多操作" }),
    );
    await user.click(
      screen.getByRole("menuitem", {
        name: "切换 Grok Build Desktop 到这个账号",
      }),
    );

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Grok Build Desktop 正在运行",
        expect.objectContaining({
          description: expect.stringContaining("手动关闭"),
        }),
      ),
    );
    expect(setDefaultAccount).not.toHaveBeenCalled();
  });

  it("switches account when Desktop is closed and imports uncollected account", async () => {
    mocks.liveState.mockResolvedValue({
      running: false,
      signedIn: true,
      recognized: true,
      imported: false,
      currentAccountId: null,
      uncollectedLogin: "charlie@example.com",
      plan: "plus",
    });
    mocks.importCurrent.mockResolvedValue({
      account: { id: "grok|user_3", login: "charlie@example.com" },
      created: true,
    });

    const user = userEvent.setup();
    renderSection();

    await waitFor(() =>
      expect(
        screen.getByText(/charlie@example\.com.*还没收录/),
      ).toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: "收录" }));
    await waitFor(() => expect(mocks.importCurrent).toHaveBeenCalledTimes(1));

    await user.click(
      screen.getByRole("button", { name: "bob@example.com 的更多操作" }),
    );
    await user.click(
      screen.getByRole("menuitem", {
        name: "切换 Grok Build Desktop 到这个账号",
      }),
    );

    await waitFor(() =>
      expect(setDefaultAccount).toHaveBeenCalledWith("grok|user_2"),
    );
  });

  it("stops live-state and status polling when Desktop is not installed and no accounts exist", async () => {
    vi.useFakeTimers();
    try {
      mocks.liveState.mockResolvedValue({ running: false, signedIn: false });
      mocks.desktopStatus.mockResolvedValue({
        supported: true,
        installed: false,
      });
      mocks.useManagedAuth.mockReturnValue({
        ...mocks.useManagedAuth(),
        accounts: [],
        defaultAccountId: null,
      });

      const view = renderSection();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(
        screen.getByText("未检测到 Grok Build Desktop"),
      ).toBeInTheDocument();
      expect(mocks.liveState).toHaveBeenCalledTimes(1);

      // 传给 useManagedAuth 的 statusRefetchInterval 在无账号时必须返回 false
      const lastCallOptions = mocks.useManagedAuth.mock.calls.at(-1)?.[3] as
        | {
            statusRefetchInterval?:
              | number
              | false
              | ((
                  status: { accounts: unknown[] } | undefined,
                ) => number | false);
          }
        | undefined;
      expect(typeof lastCallOptions?.statusRefetchInterval).toBe("function");
      if (typeof lastCallOptions?.statusRefetchInterval === "function") {
        expect(lastCallOptions.statusRefetchInterval({ accounts: [] })).toBe(
          false,
        );
        expect(
          lastCallOptions.statusRefetchInterval({ accounts: [{ id: "a" }] }),
        ).toBe(15_000);
      }

      // 推进 60s 不再产生任何 liveState 轮询（避免空转 tasklist / load_store）
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(mocks.liveState).toHaveBeenCalledTimes(1);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
