import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { proxyKeys } from "@/lib/query/proxy";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const providersState = vi.hoisted(() => ({
  data: { providers: {}, currentProviderId: "relay-1" },
  isLoading: false,
  dataUpdatedAt: 1000,
}));
const appModeState = vi.hoisted(() => ({
  data: { mode: "direct" as "direct" | "local" | "aggregate" },
}));
const getCodexWebSocketState = vi.hoisted(() => vi.fn());
const getProxyStatus = vi.hoisted(() => vi.fn());

vi.mock("@/lib/query", () => ({
  useProvidersQuery: () => providersState,
}));
vi.mock("@/lib/query/proxy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/query/proxy")>()),
  useAppMode: () => appModeState,
}));
vi.mock("@/lib/api/proxy", () => ({
  proxyApi: {
    getCodexWebSocketState,
    getProxyStatus,
  },
}));
vi.mock("@/hooks/useTauriEvent", () => ({
  useTauriEvent: () => undefined,
}));
vi.mock("@/lib/luchikey/relay", () => ({
  relayModeOf: () => "relay",
  findRelayProvider: () => undefined,
  currentRelayModel: () => undefined,
  isCodexRelayImageEnabled: () => false,
}));
vi.mock("@/lib/luchikey/keyTools", () => ({
  relayProviderKey: () => undefined,
}));
vi.mock("@/components/luchikey/useRelayActions", () => ({
  useRelaySwitch: () => vi.fn(),
}));

import { useToolRelayState } from "@/components/luchikey/home/useToolTile";

describe("useToolRelayState codexWebSocket queryKey stability", () => {
  beforeEach(() => {
    providersState.dataUpdatedAt = 1000;
    appModeState.data = { mode: "direct" };
    getCodexWebSocketState.mockReset().mockResolvedValue("on");
    getProxyStatus.mockReset().mockResolvedValue({ running: false });
  });

  it("keeps a single cache entry and skips IPC refetch when providers dataUpdatedAt changes", async () => {
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result, rerender } = renderHook(
      () => useToolRelayState("codex", undefined, false),
      { wrapper },
    );

    await waitFor(() => expect(result.current.codexWebSocket).toBe("on"));
    expect(getCodexWebSocketState).toHaveBeenCalledTimes(1);

    // Simulate periodic 10s provider refetch updating dataUpdatedAt without changing mode
    providersState.dataUpdatedAt = 11_000;
    rerender();
    providersState.dataUpdatedAt = 21_000;
    rerender();

    await waitFor(() => expect(result.current.codexWebSocket).toBe("on"));
    expect(getCodexWebSocketState).toHaveBeenCalledTimes(1);

    const entries = queryClient
      .getQueryCache()
      .findAll({ queryKey: proxyKeys.codexWebSocket });
    expect(entries).toHaveLength(1);
    expect(entries[0].queryKey).toEqual([
      ...proxyKeys.codexWebSocket,
      "direct",
    ]);
  });
});
