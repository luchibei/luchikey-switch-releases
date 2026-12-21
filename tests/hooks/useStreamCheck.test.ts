import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useStreamCheck } from "@/hooks/useStreamCheck";

const streamCheckProviderMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/api/connectivity-check", () => ({
  streamCheckProvider: streamCheckProviderMock,
}));

vi.mock("@/lib/toast", () => ({
  toast: toastMock,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && typeof opts.defaultValue === "string" ? opts.defaultValue : key,
  }),
}));

describe("useStreamCheck (M3-05)", () => {
  beforeEach(() => {
    streamCheckProviderMock.mockReset();
    toastMock.success.mockReset();
    toastMock.warning.mockReset();
    toastMock.error.mockReset();
  });

  it("displays httpStatus cleanly on operational and slow degraded checks", async () => {
    streamCheckProviderMock.mockResolvedValueOnce({
      status: "operational",
      success: true,
      message: "Reachable",
      responseTimeMs: 95,
      httpStatus: 200,
      testedAt: 1,
      retryCount: 0,
    });

    const { result } = renderHook(() => useStreamCheck("claude"));
    await act(async () => {
      await result.current.checkProvider("p1", "LuchiKey");
    });

    expect(toastMock.success).toHaveBeenCalledWith(
      "LuchiKey 连通正常 (95ms)",
      expect.objectContaining({
        description: "响应状态：HTTP 200",
        closeButton: true,
      }),
    );

    streamCheckProviderMock.mockResolvedValueOnce({
      status: "degraded",
      success: true,
      message: "Reachable",
      responseTimeMs: 2400,
      httpStatus: 404,
      testedAt: 2,
      retryCount: 0,
    });
    await act(async () => {
      await result.current.checkProvider("p1", "LuchiKey");
    });

    expect(toastMock.warning).toHaveBeenCalledWith(
      "LuchiKey 连通但较慢 (2400ms)",
      expect.objectContaining({
        description: "响应状态：HTTP 404",
        closeButton: true,
      }),
    );
  });

  it("distinguishes 401/403 auth rejection from slow reachability", async () => {
    streamCheckProviderMock.mockResolvedValueOnce({
      status: "degraded",
      success: false,
      message: "Authentication or permission required (HTTP 403)",
      responseTimeMs: 110,
      httpStatus: 403,
      testedAt: 1,
      retryCount: 0,
    });

    const { result } = renderHook(() => useStreamCheck("codex"));
    await act(async () => {
      await result.current.checkProvider("p2", "LuchiKey");
    });

    expect(toastMock.warning).toHaveBeenCalledWith(
      "LuchiKey 鉴权或权限被拒（HTTP 403）",
      expect.objectContaining({
        closeButton: true,
      }),
    );
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("reports 5xx upstream failures with HTTP status instead of transport unreachable", async () => {
    streamCheckProviderMock.mockResolvedValueOnce({
      status: "failed",
      success: false,
      message: "Upstream error (HTTP 502)",
      responseTimeMs: 150,
      httpStatus: 502,
      testedAt: 1,
      retryCount: 0,
    });

    const { result } = renderHook(() => useStreamCheck("claude"));
    await act(async () => {
      await result.current.checkProvider("p3", "LuchiKey");
    });

    expect(toastMock.error).toHaveBeenCalledWith(
      "LuchiKey 上游异常（HTTP 502）",
      expect.objectContaining({
        closeButton: true,
      }),
    );
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});
