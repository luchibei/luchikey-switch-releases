import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import i18n from "i18next";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/lib/luchikey/console", () => ({
  clearRelayConsoleLogin: vi.fn().mockResolvedValue(undefined),
}));

import {
  RelayAccountProvider,
  useRelayAccount,
} from "@/components/luchikey/account/RelayAccountProvider";
import {
  isPublicRelayQueryKey,
  relayQueryKeys,
} from "@/components/luchikey/account/queries";
import type { RelayError } from "@/lib/api/relayAccount";

function sessionExpiredError(): RelayError {
  return {
    kind: "sessionExpired",
    message: "Token has expired",
    reason: "TOKEN_EXPIRED",
  };
}

function Probe({
  targetKey,
  queryFn,
}: {
  targetKey: readonly unknown[];
  queryFn: () => Promise<unknown>;
}) {
  const { signedIn, sessionExpired } = useRelayAccount();
  useQuery({
    queryKey: targetKey,
    queryFn,
    retry: false,
    enabled: true,
  });
  return (
    <div data-testid="auth-state">
      {signedIn ? "signed-in" : "signed-out"}|
      {sessionExpired ? "expired" : "ok"}
    </div>
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  relayAccountApi.dashboard.mockReset();
});

describe("public query auth invariant", () => {
  it("classifies public keys vs authenticated keys sharing a prefix", () => {
    expect(isPublicRelayQueryKey(relayQueryKeys.publicSettings)).toBe(true);
    expect(isPublicRelayQueryKey(relayQueryKeys.agreement)).toBe(true);
    expect(isPublicRelayQueryKey(relayQueryKeys.pricingPlaza)).toBe(true);
    expect(
      isPublicRelayQueryKey(["luchikey-relay", "usage", "display-settings"]),
    ).toBe(true);
    expect(isPublicRelayQueryKey(["luchikey-relay", "captcha"])).toBe(true);

    expect(isPublicRelayQueryKey(relayQueryKeys.pricing)).toBe(false);
    expect(isPublicRelayQueryKey(relayQueryKeys.groupRates)).toBe(false);
    expect(isPublicRelayQueryKey(relayQueryKeys.dashboard)).toBe(false);
    expect(isPublicRelayQueryKey(relayQueryKeys.keys)).toBe(false);
    expect(isPublicRelayQueryKey(relayQueryKeys.groups)).toBe(false);
    expect(isPublicRelayQueryKey(relayQueryKeys.profile)).toBe(false);
    expect(isPublicRelayQueryKey(relayQueryKeys.status)).toBe(false);
    expect(isPublicRelayQueryKey(["other-scope", "public-settings"])).toBe(
      false,
    );
  });

  it.each([
    ["pricingPlaza", relayQueryKeys.pricingPlaza],
    ["publicSettings", relayQueryKeys.publicSettings],
    ["agreement", relayQueryKeys.agreement],
  ] as const)(
    "keeps signedIn session and account cache intact when public %s returns 401 sessionExpired",
    async (_label, targetKey) => {
      const client = createTestQueryClient();
      client.setQueryData(relayQueryKeys.status, {
        signedIn: true,
        remembered: true,
        twoFactorPending: false,
        host: "sub2api.luchikey.com",
        user: { id: 1, email: "user@example.com", username: "" },
      });
      client.setQueryData(relayQueryKeys.dashboard, { availableBalance: 42 });

      render(
        <QueryClientProvider client={client}>
          <RelayAccountProvider>
            <Probe
              targetKey={targetKey}
              queryFn={() => Promise.reject(sessionExpiredError())}
            />
          </RelayAccountProvider>
        </QueryClientProvider>,
      );

      await waitFor(() => {
        const state = client.getQueryState(targetKey);
        expect(state?.status).toBe("error");
      });

      expect(screen.getByTestId("auth-state")).toHaveTextContent(
        "signed-in|ok",
      );
      expect(client.getQueryData(relayQueryKeys.dashboard)).toEqual({
        availableBalance: 42,
      });
    },
  );

  it("still signs out when authenticated pricing.list returns 401 sessionExpired", async () => {
    relayAccountApi.status
      .mockResolvedValueOnce({
        signedIn: true,
        remembered: true,
        twoFactorPending: false,
        host: "sub2api.luchikey.com",
        user: { id: 1, email: "user@example.com", username: "" },
      })
      .mockResolvedValue({
        signedIn: false,
        remembered: false,
        twoFactorPending: false,
        host: "sub2api.luchikey.com",
        user: null,
      });
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "user@example.com", username: "" },
    });
    client.setQueryData(relayQueryKeys.dashboard, { availableBalance: 42 });

    render(
      <QueryClientProvider client={client}>
        <RelayAccountProvider>
          <Probe
            targetKey={relayQueryKeys.pricing}
            queryFn={() => Promise.reject(sessionExpiredError())}
          />
        </RelayAccountProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("auth-state")).toHaveTextContent(
        "signed-out|expired",
      );
    });
    expect(client.getQueryData(relayQueryKeys.dashboard)).toBeUndefined();
  });
});
