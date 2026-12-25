import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  loginAgreement: vi.fn(),
  captcha: vi.fn(),
  logout: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({
  publicSettings: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));

import {
  CREDENTIAL_STORE_TRANSIENT_REASON,
  recoverQueriesOnMirrorSwitch,
  relayQueryKeys,
  retryPublicNonTimeout,
  useGatewaySettings,
  useLoginAgreement,
} from "@/components/luchikey/account/queries";
import { RelayAccountProvider } from "@/components/luchikey/account/RelayAccountProvider";
import {
  AGREEMENT,
  SIGNED_OUT,
  gatewaySettings,
  relayError,
} from "../login/authFixtures";

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retryDelay: 0,
        gcTime: 60_000,
      },
    },
  });
}

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_OUT);
  relayAccountApi.loginAgreement.mockReset();
  relayAccountApi.captcha.mockReset();
  usageApi.publicSettings.mockReset();
});

describe("retryPublicNonTimeout", () => {
  it("skips retries for timeout errors and rateLimited while retrying other transient errors", () => {
    const timeout = relayError("timeout", "TIMEOUT");
    const network = relayError("network", "NETWORK");
    const server = relayError("server", "SERVER", { status: 502 });
    const rateLimited = relayError("rateLimited", "RATE_LIMIT", {
      status: 429,
    });
    const credTransient = {
      kind: "local" as const,
      reason: CREDENTIAL_STORE_TRANSIENT_REASON,
      message: "busy",
    };

    expect(retryPublicNonTimeout(0, timeout)).toBe(false);
    expect(retryPublicNonTimeout(0, rateLimited)).toBe(false);
    expect(retryPublicNonTimeout(0, network)).toBe(true);
    expect(retryPublicNonTimeout(1, network)).toBe(false);
    expect(retryPublicNonTimeout(0, server)).toBe(true);
    expect(retryPublicNonTimeout(1, server)).toBe(false);
    expect(retryPublicNonTimeout(0, credTransient)).toBe(true);
    expect(retryPublicNonTimeout(1, credTransient)).toBe(true);
    expect(retryPublicNonTimeout(2, credTransient)).toBe(false);
  });

  it("does not double-retry timeout on useLoginAgreement or useGatewaySettings", async () => {
    relayAccountApi.loginAgreement.mockRejectedValue(
      relayError("timeout", "TIMEOUT"),
    );
    usageApi.publicSettings.mockRejectedValue(relayError("timeout", "TIMEOUT"));

    const client = makeClient();
    const agreement = renderHook(() => useLoginAgreement(true), {
      wrapper: makeWrapper(client),
    });
    const settings = renderHook(() => useGatewaySettings(true), {
      wrapper: makeWrapper(client),
    });

    await waitFor(() => expect(agreement.result.current.isError).toBe(true));
    await waitFor(() => expect(settings.result.current.isError).toBe(true));
    expect(relayAccountApi.loginAgreement).toHaveBeenCalledTimes(1);
    expect(usageApi.publicSettings).toHaveBeenCalledTimes(1);
  });

  it("still retries non-timeout transient errors once on useLoginAgreement and useGatewaySettings", async () => {
    relayAccountApi.loginAgreement
      .mockRejectedValueOnce(relayError("network", "NETWORK"))
      .mockResolvedValueOnce(AGREEMENT);
    usageApi.publicSettings
      .mockRejectedValueOnce(relayError("server", "SERVER", { status: 503 }))
      .mockResolvedValueOnce(gatewaySettings());

    const client = makeClient();
    const agreement = renderHook(() => useLoginAgreement(true), {
      wrapper: makeWrapper(client),
    });
    const settings = renderHook(() => useGatewaySettings(true), {
      wrapper: makeWrapper(client),
    });

    await waitFor(() => expect(agreement.result.current.isSuccess).toBe(true));
    await waitFor(() => expect(settings.result.current.isSuccess).toBe(true));
    expect(relayAccountApi.loginAgreement).toHaveBeenCalledTimes(2);
    expect(usageApi.publicSettings).toHaveBeenCalledTimes(2);
  });
});

describe("recoverQueriesOnMirrorSwitch", () => {
  it("cancels and refetches in-flight login prerequisite queries while leaving succeeded ones alone", async () => {
    const client = makeClient();
    const captchaKey = [...relayQueryKeys.all, "captcha"] as const;

    let agreementCalls = 0;
    let settingsCalls = 0;
    let captchaCalls = 0;

    // 第一次调用挂起在旧镜像上
    void client
      .fetchQuery({
        queryKey: relayQueryKeys.agreement,
        queryFn: () => {
          agreementCalls += 1;
          if (agreementCalls === 1) return new Promise(() => {});
          return Promise.resolve(AGREEMENT);
        },
        retry: false,
      })
      .catch(() => {});
    void client
      .fetchQuery({
        queryKey: relayQueryKeys.publicSettings,
        queryFn: () => {
          settingsCalls += 1;
          if (settingsCalls === 1) return new Promise(() => {});
          return Promise.resolve(gatewaySettings());
        },
        retry: false,
      })
      .catch(() => {});
    void client
      .fetchQuery({
        queryKey: captchaKey,
        queryFn: () => {
          captchaCalls += 1;
          if (captchaCalls === 1) return new Promise(() => {});
          return Promise.resolve({
            captchaId: "cap_2",
            imageDataUrl: "data:image/png;base64,AAAA",
            expiresIn: 300,
          });
        },
        retry: false,
      })
      .catch(() => {});

    expect(agreementCalls).toBe(1);
    expect(settingsCalls).toBe(1);
    expect(captchaCalls).toBe(1);

    const cancelSpy = vi.spyOn(client, "cancelQueries");
    recoverQueriesOnMirrorSwitch(client);

    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalled();
      expect(agreementCalls).toBe(2);
      expect(settingsCalls).toBe(2);
      expect(captchaCalls).toBe(2);
    });
    await waitFor(() => {
      expect(client.getQueryData(relayQueryKeys.agreement)).toEqual(AGREEMENT);
      expect(client.getQueryData(relayQueryKeys.publicSettings)).toEqual(
        gatewaySettings(),
      );
      expect(client.getQueryData(captchaKey)).toMatchObject({
        captchaId: "cap_2",
      });
    });
  });

  it("is triggered by RelayAccountProvider when mirror signature changes", async () => {
    const client = makeClient();
    const captchaKey = [...relayQueryKeys.all, "captcha"] as const;
    relayAccountApi.status.mockResolvedValue({
      ...SIGNED_OUT,
      preferredOrigin: "https://sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
    });

    let agreementCalls = 0;
    let captchaCalls = 0;

    render(
      <QueryClientProvider client={client}>
        <RelayAccountProvider>
          <div>child</div>
        </RelayAccountProvider>
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(client.getQueryData(relayQueryKeys.status)).toMatchObject({
        effectiveOrigin: "https://sub2api.luchikey.com",
      }),
    );

    void client
      .fetchQuery({
        queryKey: relayQueryKeys.agreement,
        queryFn: () => {
          agreementCalls += 1;
          if (agreementCalls === 1) return new Promise(() => {});
          return Promise.resolve(AGREEMENT);
        },
        retry: false,
      })
      .catch(() => {});
    void client
      .fetchQuery({
        queryKey: captchaKey,
        queryFn: () => {
          captchaCalls += 1;
          if (captchaCalls === 1) return new Promise(() => {});
          return Promise.resolve({
            captchaId: "cap_ok",
            imageDataUrl: "data:image/png;base64,BBBB",
            expiresIn: 300,
          });
        },
        retry: false,
      })
      .catch(() => {});

    expect(agreementCalls).toBe(1);
    expect(captchaCalls).toBe(1);

    act(() => {
      client.setQueryData(relayQueryKeys.status, {
        ...SIGNED_OUT,
        preferredOrigin: null,
        effectiveOrigin: "https://luchikeyai.com",
      });
    });

    await waitFor(() => {
      expect(agreementCalls).toBe(2);
      expect(captchaCalls).toBe(2);
    });
  });
});
