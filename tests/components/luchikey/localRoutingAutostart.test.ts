import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";
import {
  maybePromptAutostartForLocalRouting,
  resetAutostartPromptForTest,
  shouldPromptAutostartForLocalRouting,
} from "@/components/luchikey/localRoutingAutostart";
import { createTestQueryClient } from "../../utils/testQueryClient";

const { settingsApiMock, toastMock } = vi.hoisted(() => ({
  settingsApiMock: {
    get: vi.fn(),
    save: vi.fn(),
    setAutoLaunch: vi.fn(),
  },
  toastMock: {
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/lib/api/settings", () => ({
  settingsApi: settingsApiMock,
}));

vi.mock("@/lib/toast", () => ({
  toast: toastMock,
}));

const t = ((key: string, opts?: { defaultValue?: string }) =>
  opts?.defaultValue ?? key) as unknown as TFunction;

describe("localRoutingAutostart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAutostartPromptForTest();
    settingsApiMock.save.mockResolvedValue(true);
    settingsApiMock.setAutoLaunch.mockResolvedValue(true);
  });

  it("only prompts when launchOnStartup is off and prompt has not been settled", () => {
    expect(shouldPromptAutostartForLocalRouting(undefined)).toBe(false);
    expect(
      shouldPromptAutostartForLocalRouting({
        showInTray: true,
        minimizeToTrayOnClose: true,
        launchOnStartup: true,
      }),
    ).toBe(false);
    expect(
      shouldPromptAutostartForLocalRouting({
        showInTray: true,
        minimizeToTrayOnClose: true,
        localRoutingAutostartPrompted: true,
      }),
    ).toBe(false);
    expect(
      shouldPromptAutostartForLocalRouting({
        showInTray: true,
        minimizeToTrayOnClose: true,
        launchOnStartup: false,
      }),
    ).toBe(true);
  });

  it("enables autostart and persists localRoutingAutostartPrompted on action click", async () => {
    const qc = createTestQueryClient();
    settingsApiMock.get.mockResolvedValue({
      showInTray: true,
      minimizeToTrayOnClose: true,
      launchOnStartup: false,
    });

    const shown = await maybePromptAutostartForLocalRouting(qc, t);
    expect(shown).toBe(true);
    expect(toastMock.info).toHaveBeenCalledTimes(1);

    // Second call in same session is deduplicated
    expect(await maybePromptAutostartForLocalRouting(qc, t)).toBe(false);

    const toastOpts = toastMock.info.mock.calls[0][1] as {
      action: { onClick: () => void };
    };
    toastOpts.action.onClick();

    await vi.waitFor(() => {
      expect(settingsApiMock.setAutoLaunch).toHaveBeenCalledWith(true);
      expect(settingsApiMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          launchOnStartup: true,
          localRoutingAutostartPrompted: true,
        }),
      );
      expect(toastMock.success).toHaveBeenCalledTimes(1);
    });
  });

  it("persists dismissal without enabling autostart on cancel click", async () => {
    const qc = createTestQueryClient();
    settingsApiMock.get.mockResolvedValue({
      showInTray: true,
      minimizeToTrayOnClose: true,
      launchOnStartup: false,
    });

    const shown = await maybePromptAutostartForLocalRouting(qc, t);
    expect(shown).toBe(true);

    const toastOpts = toastMock.info.mock.calls[0][1] as {
      cancel: { onClick: () => void };
    };
    toastOpts.cancel.onClick();

    await vi.waitFor(() => {
      expect(settingsApiMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          localRoutingAutostartPrompted: true,
        }),
      );
    });
    expect(settingsApiMock.setAutoLaunch).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent calls before settingsApi.get resolves", async () => {
    const qc = createTestQueryClient();
    let resolveGet!: (value: Record<string, unknown>) => void;
    settingsApiMock.get.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveGet = resolve;
        }),
    );

    const first = maybePromptAutostartForLocalRouting(qc, t);
    const second = maybePromptAutostartForLocalRouting(qc, t);
    resolveGet({
      showInTray: true,
      minimizeToTrayOnClose: true,
      launchOnStartup: false,
    });

    expect(await Promise.all([first, second])).toEqual([true, false]);
    expect(toastMock.info).toHaveBeenCalledTimes(1);
  });

  it("releases the session lock when setAutoLaunch fails so the user can retry", async () => {
    const qc = createTestQueryClient();
    settingsApiMock.get.mockResolvedValue({
      showInTray: true,
      minimizeToTrayOnClose: true,
      launchOnStartup: false,
    });
    settingsApiMock.setAutoLaunch.mockRejectedValueOnce(new Error("denied"));

    expect(await maybePromptAutostartForLocalRouting(qc, t)).toBe(true);
    const toastOpts = toastMock.info.mock.calls[0][1] as {
      action: { onClick: () => void };
    };
    toastOpts.action.onClick();

    await vi.waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledTimes(1);
    });
    // 失败后释放本会话锁，后续还能再提示
    expect(await maybePromptAutostartForLocalRouting(qc, t)).toBe(true);
    expect(toastMock.info).toHaveBeenCalledTimes(2);
  });

  it("toasts warning when setAutoLaunch succeeds but persisting settings fails", async () => {
    const qc = createTestQueryClient();
    settingsApiMock.get.mockResolvedValue({
      showInTray: true,
      minimizeToTrayOnClose: true,
      launchOnStartup: false,
    });
    settingsApiMock.save.mockRejectedValueOnce(new Error("disk full"));

    expect(await maybePromptAutostartForLocalRouting(qc, t)).toBe(true);
    const toastOpts = toastMock.info.mock.calls[0][1] as {
      action: { onClick: () => void };
    };
    toastOpts.action.onClick();

    await vi.waitFor(() => {
      expect(toastMock.warning).toHaveBeenCalledTimes(1);
    });
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });
});
