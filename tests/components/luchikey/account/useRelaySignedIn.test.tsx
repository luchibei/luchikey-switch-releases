import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RelayAccountStatus } from "@/lib/api/relayAccount";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));

import {
  relayQueryKeys,
  useRelaySignedIn,
} from "@/components/luchikey/account/queries";

const makeStatus = (
  overrides: Partial<RelayAccountStatus> = {},
): RelayAccountStatus => ({
  signedIn: true,
  remembered: true,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
  effectiveOrigin: "https://sub2api.luchikey.com",
  user: { id: 1, email: "a@example.com", username: "a" },
  ...overrides,
});

describe("useRelaySignedIn select stability (A5)", () => {
  beforeEach(() => {
    relayAccountApi.status.mockReset();
  });

  it("skips re-renders when unrelated status fields change while signedIn remains true, and updates on flip", async () => {
    relayAccountApi.status.mockResolvedValue(makeStatus());
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    let renders = 0;
    const { result } = renderHook(
      () => {
        renders += 1;
        return useRelaySignedIn();
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current).toBe(true));
    const rendersWhenSignedIn = renders;

    // Updating origin or username must NOT re-render useRelaySignedIn consumers
    await act(async () => {
      client.setQueryData(
        relayQueryKeys.status,
        makeStatus({
          effectiveOrigin: "https://mirror.luchikey.cn",
          user: { id: 1, email: "a@example.com", username: "renamed" },
        }),
      );
      await Promise.resolve();
    });
    expect(result.current).toBe(true);
    expect(renders).toBe(rendersWhenSignedIn);

    // Flipping signedIn to false DOES re-render
    await act(async () => {
      client.setQueryData(
        relayQueryKeys.status,
        makeStatus({ signedIn: false, user: null }),
      );
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current).toBe(false));
    expect(renders).toBe(rendersWhenSignedIn + 1);
  });
});
