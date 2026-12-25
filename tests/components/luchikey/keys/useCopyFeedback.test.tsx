import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const copySecret = vi.hoisted(() => vi.fn());
const copyText = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/luchikey/secretClipboard", () => ({ copySecret }));
vi.mock("@/lib/clipboard", () => ({ copyText }));
vi.mock("@/lib/toast", () => ({ toast }));

import { useCopyFeedback } from "@/components/luchikey/kit/useCopyFeedback";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useCopyFeedback secret fallback warning", () => {
  it("warns with default fallback toast when secret copy degrades without custom fallbackMessage", async () => {
    copySecret.mockResolvedValue({
      protection: "fallback",
      clearAfterSecs: null,
    });
    const { result } = renderHook(() => useCopyFeedback());

    await act(async () => {
      await result.current.copy("sk-secret", {
        secret: true,
        successMessage: "已复制",
      });
    });

    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.warning.mock.calls[0][0]).toContain("普通剪贴板");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("prefers custom fallbackMessage when provided", async () => {
    copySecret.mockResolvedValue({
      protection: "fallback",
      clearAfterSecs: null,
    });
    const { result } = renderHook(() => useCopyFeedback());

    await act(async () => {
      await result.current.copy("sk-secret", {
        secret: true,
        fallbackMessage: "自定义降级提示",
      });
    });

    expect(toast.warning).toHaveBeenCalledWith("自定义降级提示");
  });
});
