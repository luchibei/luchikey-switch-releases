import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listenMock = vi.hoisted(() => vi.fn());
const reportFrontendErrorMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));

vi.mock("@/lib/frontendLogger", () => ({
  reportFrontendError: (...args: unknown[]) => reportFrontendErrorMock(...args),
}));

import { useTauriEvent } from "@/hooks/useTauriEvent";

describe("useTauriEvent", () => {
  beforeEach(() => {
    listenMock.mockReset();
    reportFrontendErrorMock.mockReset();
  });

  it("subscribes by default (enabled = true) and cleans up on unmount", async () => {
    const off = vi.fn();
    let captured: ((event: { payload: string }) => void) | undefined;
    listenMock.mockImplementation(async (_name, cb) => {
      captured = cb;
      return off;
    });

    const handler = vi.fn();
    const { unmount } = renderHook(() => useTauriEvent("demo-event", handler));

    await waitFor(() => expect(listenMock).toHaveBeenCalledTimes(1));
    expect(listenMock).toHaveBeenCalledWith("demo-event", expect.any(Function));

    captured?.({ payload: "hello" });
    expect(handler).toHaveBeenCalledWith("hello");

    unmount();
    expect(off).toHaveBeenCalledTimes(1);
  });

  it("skips subscribing when enabled is false and toggles cleanly between false and true", async () => {
    const off = vi.fn();
    listenMock.mockResolvedValue(off);

    const handler = vi.fn();
    const { rerender, unmount } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useTauriEvent("codex-websocket-changed", handler, enabled),
      { initialProps: { enabled: false } },
    );

    expect(listenMock).not.toHaveBeenCalled();

    rerender({ enabled: true });
    await waitFor(() => expect(listenMock).toHaveBeenCalledTimes(1));

    rerender({ enabled: false });
    expect(off).toHaveBeenCalledTimes(1);

    unmount();
    expect(off).toHaveBeenCalledTimes(1);
  });

  it("immediately unlistens if enabled turns false while listen() is still pending", async () => {
    let resolveListen!: (off: () => void) => void;
    const off = vi.fn();
    listenMock.mockImplementation(
      () =>
        new Promise<() => void>((resolve) => {
          resolveListen = resolve;
        }),
    );

    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useTauriEvent("pending-event", vi.fn(), enabled),
      { initialProps: { enabled: true } },
    );

    expect(listenMock).toHaveBeenCalledTimes(1);
    rerender({ enabled: false });

    resolveListen(off);
    await waitFor(() => expect(off).toHaveBeenCalledTimes(1));
  });
});
