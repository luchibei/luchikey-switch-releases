import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import "@testing-library/jest-dom";

import { AutoFailoverConfigPanel } from "@/components/proxy/AutoFailoverConfigPanel";
import type { AppProxyConfig } from "@/types/proxy";

const toastErrorMock = vi.fn();

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastErrorMock(...args),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, optsOrDefault?: string | Record<string, unknown>) => {
      const enMap: Record<string, string> = {
        "proxy.autoFailover.streamingIdle": "Streaming Idle Timeout",
        "common.save": "Save",
        "common.reset": "Reset",
        "common.retry": "Retry",
      };
      if (key === "proxy.autoFailover.validationFailed") {
        const fields =
          typeof optsOrDefault === "object" && optsOrDefault
            ? String(optsOrDefault.fields ?? "")
            : "";
        return `Out of range: ${fields}`;
      }
      return enMap[key] ?? key;
    },
  }),
}));

const { useAppProxyConfigMock, mutateAsyncMock, useUpdateAppProxyConfigMock } =
  vi.hoisted(() => {
    const mutateAsync = vi.fn();
    return {
      useAppProxyConfigMock: vi.fn(),
      mutateAsyncMock: mutateAsync,
      useUpdateAppProxyConfigMock: vi.fn(() => ({
        mutateAsync,
        isPending: false,
      })),
    };
  });

vi.mock("@/lib/query/proxy", () => ({
  useAppProxyConfig: (...args: unknown[]) => useAppProxyConfigMock(...args),
  useUpdateAppProxyConfig: () => useUpdateAppProxyConfigMock(),
}));

const validConfig: AppProxyConfig = {
  appType: "claude",
  enabled: true,
  autoFailoverEnabled: true,
  maxRetries: 3,
  streamingFirstByteTimeout: 60,
  streamingIdleTimeout: 120,
  nonStreamingTimeout: 600,
  circuitFailureThreshold: 5,
  circuitSuccessThreshold: 2,
  circuitTimeoutSeconds: 60,
  circuitErrorRateThreshold: 0.5,
  circuitMinRequests: 10,
};

describe("AutoFailoverConfigPanel", () => {
  beforeEach(() => {
    toastErrorMock.mockReset();
    mutateAsyncMock.mockReset();
    useAppProxyConfigMock.mockReset();
    useUpdateAppProxyConfigMock.mockReturnValue({
      mutateAsync: mutateAsyncMock,
      isPending: false,
    });
  });

  it("shows locale-agnostic '0 / 60-600' range copy without hardcoded Chinese on invalid streamingIdleTimeout", async () => {
    useAppProxyConfigMock.mockReturnValue({
      data: validConfig,
      isLoading: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<AutoFailoverConfigPanel appType="claude" />);

    const idleInput = screen.getByLabelText(
      "Streaming Idle Timeout",
    ) as HTMLInputElement;
    fireEvent.change(idleInput, { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledTimes(1);
    });
    const message = String(toastErrorMock.mock.calls[0][0]);
    expect(message).toContain("Streaming Idle Timeout: 0 / 60-600");
    expect(message).not.toMatch(/[\u4e00-\u9fff]/);
    expect(mutateAsyncMock).not.toHaveBeenCalled();

    // Boundary value 0 is accepted
    toastErrorMock.mockReset();
    mutateAsyncMock.mockResolvedValueOnce(undefined);
    fireEvent.change(idleInput, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mutateAsyncMock).toHaveBeenCalledWith(
        expect.objectContaining({ streamingIdleTimeout: 0 }),
      );
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("disables inputs and Save when config fails to load and exposes a Retry action", () => {
    const refetchMock = vi.fn();
    useAppProxyConfigMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      isFetching: false,
      error: new Error("Failed to read proxy config"),
      refetch: refetchMock,
    });

    render(<AutoFailoverConfigPanel appType="claude" />);

    const errorMessage = screen.getByText("Failed to read proxy config");
    expect(errorMessage.closest('[role="alert"]')).toBeInTheDocument();

    const saveButton = screen.getByRole("button", { name: "Save" });
    const resetButton = screen.getByRole("button", { name: "Reset" });
    const idleInput = screen.getByLabelText("Streaming Idle Timeout");

    expect(saveButton).toBeDisabled();
    expect(resetButton).toBeDisabled();
    expect(idleInput).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetchMock).toHaveBeenCalledTimes(1);
    expect(mutateAsyncMock).not.toHaveBeenCalled();
  });
});
