import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { queryClient } from "@/lib/query/queryClient";
import { useDeleteSessionMutation } from "@/lib/query/mutations";
import { sessionsApi } from "@/lib/api";
import { relayAccountApi } from "@/lib/api/relayAccount";
import {
  afterFailure,
  nextAttempt,
  orderFingerprint,
} from "@/components/luchikey/wallet/payment/orderAttempt";
import { useOnboardingProgress } from "@/components/luchikey/home/onboarding";
import { RELAY_APPS, RELAY_PROVIDER_IDS } from "@/config/edition";
import { useKeyTests } from "@/components/luchikey/keys/useKeyTests";

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({ signedIn: true, status: { user: { id: 123 } } }),
}));
vi.mock("@/components/luchikey/account/queries", () => ({
  useRelayKeys: () => ({
    data: [{ id: 1, name: "my-key", status: "active" }],
  }),
  useRelayDashboard: () => ({
    data: { availableBalance: 5, totalRequests: 0, todayRequests: 0 },
  }),
}));

beforeEach(() => onlineManager.setOnline(true));
afterEach(() => {
  onlineManager.setOnline(true);
  queryClient.clear();
  vi.restoreAllMocks();
});

describe("v1.0.21 audit regressions", () => {
  it("executes local session deletion immediately while offline", async () => {
    const command = vi.spyOn(sessionsApi, "delete").mockResolvedValue(true);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const session = {
      providerId: "claude",
      sessionId: "fixture",
      sourcePath: "/tmp/audit-fixture-only",
    };
    const { result } = renderHook(() => useDeleteSessionMutation(), {
      wrapper,
    });
    onlineManager.setOnline(false);
    act(() => result.current.mutate(session));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.isPaused).toBe(false);
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith(session);
  });

  it.each([502, 503, 504])(
    "reuses the same idempotency key after %s but rotates after 400/500",
    (status) => {
      let next = 0;
      const makeKey = () => `order-${++next}`;
      const basket = orderFingerprint({
        amount: 8,
        method: "alipay",
        couponId: null,
      });
      const original = nextAttempt(null, basket, makeKey);
      const unsettled = afterFailure(original, {
        kind: "server",
        message: "upstream unavailable",
        status,
      });
      expect(nextAttempt(unsettled, basket, makeKey).key).toBe("order-1");

      const badReq = afterFailure(original, {
        kind: "server",
        message: "bad request",
        status: 400,
      });
      expect(nextAttempt(badReq, basket, makeKey).key).toBe("order-2");

      const internal = afterFailure(original, {
        kind: "server",
        message: "internal",
        status: 500,
      });
      expect(nextAttempt(internal, basket, makeKey).key).toBe("order-3");
    },
  );

  it("keeps onboarding visible after first local tool setup while requests are zero", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    for (const app of RELAY_APPS) {
      client.setQueryData(["providers", app], {
        providers: {},
        currentProviderId: "",
      });
    }
    const { result } = renderHook(() => useOnboardingProgress(), { wrapper });
    const id = RELAY_PROVIDER_IDS.claude;
    act(() => {
      client.setQueryData(["providers", "claude"], {
        providers: { [id]: { id, name: "relay", settingsConfig: {} } },
        currentProviderId: id,
      });
    });
    await waitFor(() =>
      expect(result.current).toMatchObject({
        hasRequests: false,
        hasKey: true,
        toolConfigured: true,
        visible: true,
      }),
    );
    client.clear();
  });

  it("suppresses stale global onError after account reset()", async () => {
    let finish!: (e: unknown) => void;
    vi.spyOn(relayAccountApi, "testKey").mockReturnValue(
      new Promise((_, reject) => {
        finish = reject;
      }),
    );
    const report = vi.fn();
    const { result } = renderHook(() => useKeyTests(report));
    let task!: Promise<void>;
    act(() => {
      task = result.current.run(9);
    });
    act(() => result.current.reset());
    await act(async () => {
      finish({
        kind: "sessionExpired",
        message: "signed in to another account meanwhile",
      });
      await task;
    });
    expect(result.current.stateOf(9).phase).toBe("idle");
    expect(report).not.toHaveBeenCalled();
  });
});
