import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const relayAccountApi = vi.hoisted(() => ({
  setPreferredOrigin: vi.fn(),
}));
const mockRelayAccountRef = vi.hoisted<{ current: unknown }>(() => ({
  current: null,
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useOptionalRelayAccount: () => mockRelayAccountRef.current,
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import {
  MirrorOriginButton,
  useMirrorOriginSwitch,
} from "@/components/luchikey/shell/MirrorOriginMenu";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { AGREEMENT, SIGNED_OUT, gatewaySettings } from "../login/authFixtures";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.setPreferredOrigin.mockReset();
  mockRelayAccountRef.current = null;
});

function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 60_000 } },
  });
}

describe("MirrorOriginMenu fallback order", () => {
  it("shows availableOrigins[0] (luchikeyai.com) ahead of status.host when effectiveOrigin is empty", () => {
    const qc = makeClient();
    qc.setQueryData(relayQueryKeys.status, {
      ...SIGNED_OUT,
      host: "sub2api.luchikey.com",
      preferredOrigin: null,
      effectiveOrigin: null,
      availableOrigins: [
        "https://luchikeyai.com",
        "https://sub2api.luchikey.com",
      ],
    });

    render(
      <QueryClientProvider client={qc}>
        <MirrorOriginButton alwaysVisible />
      </QueryClientProvider>,
    );

    const badge = screen.getByTestId("lk-title-mirror-badge");
    expect(badge).toHaveTextContent("luchikeyai.com");
    expect(badge).toHaveAttribute("data-origin", "luchikeyai.com");
  });

  it("shows preferredOrigin ahead of availableOrigins[0] and status.host when effectiveOrigin is empty", () => {
    const qc = makeClient();
    qc.setQueryData(relayQueryKeys.status, {
      ...SIGNED_OUT,
      host: "sub2api.luchikey.com",
      preferredOrigin: "https://app.luchikey.org",
      effectiveOrigin: "",
      availableOrigins: ["https://luchikeyai.com", "https://app.luchikey.org"],
    });

    render(
      <QueryClientProvider client={qc}>
        <MirrorOriginButton alwaysVisible />
      </QueryClientProvider>,
    );

    const badge = screen.getByTestId("lk-title-mirror-badge");
    expect(badge).toHaveTextContent("app.luchikey.org");
    expect(badge).toHaveAttribute("data-origin", "app.luchikey.org");
  });

  it("falls back to status.host when fallbackWhenEmpty is false and both origins are empty", () => {
    const qc = makeClient();
    qc.setQueryData(relayQueryKeys.status, {
      ...SIGNED_OUT,
      host: "sub2api.luchikey.com",
      preferredOrigin: null,
      effectiveOrigin: null,
      availableOrigins: [
        "https://luchikeyai.com",
        "https://sub2api.luchikey.com",
      ],
    });

    render(
      <QueryClientProvider client={qc}>
        <MirrorOriginButton alwaysVisible={false} />
      </QueryClientProvider>,
    );

    const badge = screen.getByTestId("lk-title-mirror-badge");
    expect(badge).toHaveTextContent("luchikey.com");
    expect(badge).toHaveAttribute("data-origin", "sub2api.luchikey.com");
  });
});

describe("useMirrorOriginSwitch prerequisite recovery", () => {
  it("cancels and refetches in-flight login prerequisites when switching mirror without a provider", async () => {
    const qc = makeClient();
    qc.setQueryData(relayQueryKeys.status, {
      ...SIGNED_OUT,
      preferredOrigin: "https://sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
      availableOrigins: [
        "https://luchikeyai.com",
        "https://sub2api.luchikey.com",
      ],
    });
    relayAccountApi.setPreferredOrigin.mockResolvedValueOnce({
      ...SIGNED_OUT,
      preferredOrigin: null,
      effectiveOrigin: "https://luchikeyai.com",
      availableOrigins: [
        "https://luchikeyai.com",
        "https://sub2api.luchikey.com",
      ],
    });

    let agreementCalls = 0;
    let settingsCalls = 0;
    let captchaCalls = 0;
    const captchaKey = [...relayQueryKeys.all, "captcha"] as const;

    void qc
      .fetchQuery({
        queryKey: relayQueryKeys.agreement,
        queryFn: () => {
          agreementCalls += 1;
          if (agreementCalls === 1) return new Promise(() => {});
          return Promise.resolve(AGREEMENT);
        },
      })
      .catch(() => {});
    void qc
      .fetchQuery({
        queryKey: relayQueryKeys.publicSettings,
        queryFn: () => {
          settingsCalls += 1;
          if (settingsCalls === 1) return new Promise(() => {});
          return Promise.resolve(gatewaySettings());
        },
      })
      .catch(() => {});
    void qc
      .fetchQuery({
        queryKey: captchaKey,
        queryFn: () => {
          captchaCalls += 1;
          if (captchaCalls === 1) return new Promise(() => {});
          return Promise.resolve({
            captchaId: "cap_new",
            imageDataUrl: "data:image/png;base64,AAAA",
            expiresIn: 300,
          });
        },
      })
      .catch(() => {});

    let switchFn!: (target: string | null) => Promise<void>;
    function Harness() {
      const { selectMirror } = useMirrorOriginSwitch(true);
      switchFn = selectMirror;
      return null;
    }

    render(
      <QueryClientProvider client={qc}>
        <Harness />
      </QueryClientProvider>,
    );

    const cancelSpy = vi.spyOn(qc, "cancelQueries");
    await act(async () => {
      await switchFn(null);
    });

    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalled();
      expect(agreementCalls).toBe(2);
      expect(settingsCalls).toBe(2);
      expect(captchaCalls).toBe(2);
    });
  });

  it("runs fallback recovery when provider is mounted but initial status is still undefined", async () => {
    const qc = makeClient();
    mockRelayAccountRef.current = {
      status: undefined,
      dismissGatewayError: vi.fn(),
    };
    relayAccountApi.setPreferredOrigin.mockResolvedValueOnce({
      ...SIGNED_OUT,
      preferredOrigin: "https://luchikeyai.com",
      effectiveOrigin: "https://luchikeyai.com",
      availableOrigins: [
        "https://luchikeyai.com",
        "https://sub2api.luchikey.com",
      ],
    });

    let agreementCalls = 0;
    void qc
      .fetchQuery({
        queryKey: relayQueryKeys.agreement,
        queryFn: () => {
          agreementCalls += 1;
          if (agreementCalls === 1) return new Promise(() => {});
          return Promise.resolve(AGREEMENT);
        },
      })
      .catch(() => {});

    let switchFn!: (target: string | null) => Promise<void>;
    function Harness() {
      const { selectMirror } = useMirrorOriginSwitch(true);
      switchFn = selectMirror;
      return null;
    }

    render(
      <QueryClientProvider client={qc}>
        <Harness />
      </QueryClientProvider>,
    );

    const cancelSpy = vi.spyOn(qc, "cancelQueries");
    await act(async () => {
      await switchFn("https://luchikeyai.com");
    });

    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalled();
      expect(agreementCalls).toBe(2);
    });
  });
});
