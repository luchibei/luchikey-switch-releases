import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useImportExport } from "@/hooks/useImportExport";

const toastSuccessMock = vi.fn();
const toastErrorMock = vi.fn();
const toastWarningMock = vi.fn();

vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccessMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
    warning: (...args: unknown[]) => toastWarningMock(...args),
  },
}));

const openFileDialogMock = vi.fn();
const importConfigMock = vi.fn();
const saveFileDialogMock = vi.fn();
const exportConfigMock = vi.fn();
const syncCurrentProvidersLiveMock = vi.fn();

vi.mock("@/lib/api", () => ({
  settingsApi: {
    openFileDialog: (...args: unknown[]) => openFileDialogMock(...args),
    importConfigFromFile: (...args: unknown[]) => importConfigMock(...args),
    saveFileDialog: (...args: unknown[]) => saveFileDialogMock(...args),
    exportConfigToFile: (...args: unknown[]) => exportConfigMock(...args),
    syncCurrentProvidersLive: (...args: unknown[]) =>
      syncCurrentProvidersLiveMock(...args),
  },
}));

describe("useImportExport Hook (edge cases)", () => {
  beforeEach(() => {
    openFileDialogMock.mockReset();
    importConfigMock.mockReset();
    saveFileDialogMock.mockReset();
    exportConfigMock.mockReset();
    toastSuccessMock.mockReset();
    toastErrorMock.mockReset();
    toastWarningMock.mockReset();
    syncCurrentProvidersLiveMock.mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([undefined, "provider sync failed"])(
    "consumes a committed selection once and allows deliberate reselection (warning: %s)",
    async (warning) => {
      openFileDialogMock.mockResolvedValue("/one/config.sql");
      importConfigMock.mockResolvedValue({
        success: true,
        backupId: "before",
        warning,
      });
      const { result } = renderHook(() => useImportExport());
      await act(async () => {
        await result.current.selectImportFile();
      });
      const savedImport = result.current.importConfig;
      await act(async () => {
        await Promise.all([savedImport(), savedImport()]);
      });
      expect(importConfigMock).toHaveBeenCalledTimes(1);
      expect(result.current.selectedFile).toBe("");
      expect(result.current.backupId).toBe("before");
      expect(result.current.status).toBe(
        warning ? "partial-success" : "success",
      );
      await act(async () => {
        await savedImport();
      });
      expect(importConfigMock).toHaveBeenCalledTimes(1);
      openFileDialogMock.mockResolvedValue("/two/config.sql");
      await act(async () => {
        await result.current.selectImportFile();
      });
      expect(result.current.selectedFile).toBe("/two/config.sql");
      expect(result.current.backupId).toBeNull();
      await act(async () => {
        await result.current.importConfig();
      });
      expect(importConfigMock).toHaveBeenLastCalledWith("/two/config.sql");
    },
  );

  it("blocks a competing backup operation until the dialog closes, then permits retry", async () => {
    openFileDialogMock.mockResolvedValue("/one/config.sql");
    let finish!: (path: string | null) => void;
    saveFileDialogMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { result } = renderHook(() => useImportExport());
    await act(async () => {
      await result.current.selectImportFile();
    });
    let saving!: Promise<void>;
    act(() => {
      saving = result.current.exportConfig();
      void result.current.exportConfig();
      void result.current.importConfig();
      void result.current.selectImportFile();
      result.current.clearSelection();
    });
    expect(saveFileDialogMock).toHaveBeenCalledTimes(1);
    expect(openFileDialogMock).toHaveBeenCalledTimes(1);
    expect(importConfigMock).not.toHaveBeenCalled();
    expect(result.current.selectedFile).toBe("/one/config.sql");
    expect(result.current.isBusy).toBe(true);
    await act(async () => {
      finish(null);
      await saving;
    });
    expect(result.current.isBusy).toBe(false);
    importConfigMock.mockResolvedValue({ success: false, message: "invalid" });
    await act(async () => {
      await result.current.importConfig();
    });
    expect(importConfigMock).toHaveBeenCalledTimes(1);
    expect(result.current.selectedFile).toBe("/one/config.sql");
  });

  it.each([undefined, "sync failed"])(
    "distinguishes a refresh error after successful import from a failed import (warning: %s)",
    async (warning) => {
      openFileDialogMock.mockResolvedValue("/one/config.sql");
      importConfigMock.mockResolvedValue({
        success: true,
        backupId: "before",
        warning,
      });
      const onImportSuccess = vi.fn().mockRejectedValue(new Error("refresh"));
      const { result } = renderHook(() => useImportExport({ onImportSuccess }));
      await act(async () => {
        await result.current.selectImportFile();
      });
      await act(async () => {
        await result.current.importConfig();
      });
      expect(result.current.status).toBe(
        warning ? "partial-success" : "refresh-warning",
      );
      expect(result.current.backupId).toBe("before");
      expect(result.current.selectedFile).toBe("");
      expect(toastErrorMock).not.toHaveBeenCalled();
      expect(toastWarningMock).toHaveBeenCalledTimes(1);
      if (warning) expect(result.current.errorMessage).toContain(warning);
    },
  );

  it("keeps state unchanged when file dialog resolves to null", async () => {
    openFileDialogMock.mockResolvedValue(null);
    const { result } = renderHook(() => useImportExport());

    await act(async () => {
      await result.current.selectImportFile();
    });

    expect(result.current.selectedFile).toBe("");
    expect(result.current.status).toBe("idle");
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("resetStatus clears errors but preserves selected file", async () => {
    openFileDialogMock.mockResolvedValue("/config.json");
    importConfigMock.mockResolvedValue({ success: false, message: "broken" });
    const { result } = renderHook(() => useImportExport());

    await act(async () => {
      await result.current.selectImportFile();
    });

    await act(async () => {
      await result.current.importConfig();
    });

    act(() => {
      result.current.resetStatus();
    });

    expect(result.current.selectedFile).toBe("/config.json");
    expect(result.current.status).toBe("idle");
    expect(result.current.errorMessage).toBeNull();
    expect(result.current.backupId).toBeNull();
  });

  it("does not call onImportSuccess when import fails", async () => {
    openFileDialogMock.mockResolvedValue("/config.json");
    importConfigMock.mockResolvedValue({
      success: false,
      message: "invalid",
    });
    const onImportSuccess = vi.fn();
    const { result } = renderHook(() => useImportExport({ onImportSuccess }));

    await act(async () => {
      await result.current.selectImportFile();
    });

    await act(async () => {
      await result.current.importConfig();
    });

    expect(onImportSuccess).not.toHaveBeenCalled();
    expect(result.current.status).toBe("error");
  });

  it("propagates export success message to toast with saved path", async () => {
    saveFileDialogMock.mockResolvedValue("/exports/config.json");
    exportConfigMock.mockResolvedValue({
      success: true,
      filePath: "/final/config.json",
    });
    const { result } = renderHook(() => useImportExport());

    await act(async () => {
      await result.current.exportConfig();
    });

    expect(exportConfigMock).toHaveBeenCalledWith("/exports/config.json");
    expect(toastSuccessMock).toHaveBeenCalledWith(
      expect.stringContaining("/final/config.json"),
      expect.objectContaining({ closeButton: true }),
    );
  });
});
