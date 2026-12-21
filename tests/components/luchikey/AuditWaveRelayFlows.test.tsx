import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { TEMPLATE_TYPES } from "@/config/constants";
import { isUsageTemplateVisibleInEdition } from "@/components/UsageScriptModal";
import {
  CREDENTIAL_STORE_TRANSIENT_REASON,
  isCredentialStoreTransientError,
  relayStatusRetryDelay,
  retryRelayStatus,
  retryTransient,
} from "@/components/luchikey/account/queries";
import type { NetworkSelfCheckReport } from "@/lib/api/networkSelfCheck";

const invokeMock = vi.hoisted(() => vi.fn());
const fetchModelsForConfig = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: () => true,
}));
vi.mock("@/lib/api/model-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/model-fetch")>()),
  fetchModelsForConfig,
}));

import { checkRelayKey } from "@/lib/luchikey/relay";
import { runNetworkSelfCheck } from "@/lib/api/networkSelfCheck";
import { NetworkSelfCheckPanel } from "@/components/luchikey/NetworkSelfCheckPanel";
import { relayAccountApi } from "@/lib/api/relayAccount";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  invokeMock.mockReset();
  fetchModelsForConfig.mockReset();
});

describe("P1-8 usage script template visibility", () => {
  it("hides SUB2API, NEW_API, TOKEN_PLAN and BALANCE templates in LuchiKey edition", () => {
    expect(isUsageTemplateVisibleInEdition(TEMPLATE_TYPES.SUB2API, true)).toBe(
      false,
    );
    expect(isUsageTemplateVisibleInEdition(TEMPLATE_TYPES.NEW_API, true)).toBe(
      false,
    );
    expect(
      isUsageTemplateVisibleInEdition(TEMPLATE_TYPES.TOKEN_PLAN, true),
    ).toBe(false);
    expect(isUsageTemplateVisibleInEdition(TEMPLATE_TYPES.BALANCE, true)).toBe(
      false,
    );
    expect(isUsageTemplateVisibleInEdition(TEMPLATE_TYPES.GENERAL, true)).toBe(
      true,
    );
    expect(isUsageTemplateVisibleInEdition(TEMPLATE_TYPES.CUSTOM, true)).toBe(
      true,
    );
  });
});

describe("P1-11 checkRelayKey business rejection", () => {
  it("returns rejected immediately on HTTP 403 without retrying fallback mirrors", async () => {
    fetchModelsForConfig.mockRejectedValue(
      new Error("HTTP 403 API_KEY_EXPIRED"),
    );
    const result = await checkRelayKey("sk-expired-key-123456");
    expect(result).toEqual({
      status: "rejected",
      httpStatus: 403,
      message: "HTTP 403 API_KEY_EXPIRED",
    });
    expect(fetchModelsForConfig).toHaveBeenCalledTimes(1);
  });

  it("returns rejected immediately on HTTP 429 without retrying fallback mirrors", async () => {
    fetchModelsForConfig.mockRejectedValue(
      new Error("HTTP 429 Too Many Requests"),
    );
    const result = await checkRelayKey("sk-limited-key-123456");
    expect(result).toEqual({
      status: "rejected",
      httpStatus: 429,
      message: "HTTP 429 Too Many Requests",
    });
    expect(fetchModelsForConfig).toHaveBeenCalledTimes(1);
  });
});

describe("P1-12 credential_store_transient backoff retry", () => {
  it("recognizes credential_store_transient and retries with bounded exponential backoff", () => {
    const transient = {
      kind: "local" as const,
      reason: CREDENTIAL_STORE_TRANSIENT_REASON,
      message: "credential store is temporarily unavailable",
    };
    const unrelated = {
      kind: "local" as const,
      reason: "OTHER",
      message: "other error",
    };

    expect(isCredentialStoreTransientError(transient)).toBe(true);
    expect(isCredentialStoreTransientError(unrelated)).toBe(false);

    expect(retryRelayStatus(0, transient)).toBe(true);
    expect(retryRelayStatus(3, transient)).toBe(true);
    expect(retryRelayStatus(4, transient)).toBe(false);
    expect(retryRelayStatus(0, unrelated)).toBe(false);

    expect(retryTransient(0, transient)).toBe(true);
    expect(retryTransient(1, transient)).toBe(true);
    expect(retryTransient(2, transient)).toBe(false);

    expect(relayStatusRetryDelay(0)).toBe(1000);
    expect(relayStatusRetryDelay(1)).toBe(2000);
    expect(relayStatusRetryDelay(5)).toBe(10_000);
  });
});

describe("P1-15 runNetworkSelfCheck IPC and panel", () => {
  it("invokes run_network_self_check and renders structured report", async () => {
    const mockReport: NetworkSelfCheckReport = {
      checkedAt: "2026-12-16T05:00:00Z",
      proxyRunning: true,
      proxyPort: 15721,
      loopbackReachable: true,
      loopbackConflict: null,
      systemProxyDetected: null,
      preferredOrigin: "https://sub2api.luchi.cc",
      wsProbeOk: true,
      wsProbeLatencyMs: 42,
      wsProbeError: null,
      origins: [
        {
          origin: "https://sub2api.luchi.cc",
          ok: true,
          statusCode: 200,
          latencyMs: 38,
          error: null,
        },
        {
          origin: "https://sub2api.luchikey.com",
          ok: false,
          statusCode: null,
          latencyMs: null,
          error: "timeout",
        },
      ],
      summary: "所有核心链路正常",
    };
    invokeMock.mockResolvedValue(mockReport);

    const direct = await runNetworkSelfCheck();
    expect(invokeMock).toHaveBeenCalledWith("run_network_self_check");
    expect(direct.preferredOrigin).toBe("https://sub2api.luchi.cc");

    const user = userEvent.setup();
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    render(<NetworkSelfCheckPanel variant="card" />, { wrapper });

    await user.click(screen.getByTestId("network-self-check-run"));
    await waitFor(() => {
      expect(
        screen.getByTestId("network-self-check-result"),
      ).toBeInTheDocument();
    });
    expect(screen.getByTestId("network-self-check-summary")).toHaveTextContent(
      "镜像域 1/2 可达（推荐 https://sub2api.luchi.cc）；本地代理 :15721 正常；WS 握手正常",
    );
    expect(screen.getByText("https://sub2api.luchi.cc")).toBeInTheDocument();
    expect(
      screen.queryByText(
        /luchikey\.networkSelfCheck\.pacOnlyHint|PAC 自动代理/,
      ),
    ).not.toBeInTheDocument();
  });

  it("shows a manual-proxy hint when only a macOS PAC auto-proxy is detected", async () => {
    invokeMock.mockResolvedValue({
      checkedAt: "2026-12-16T05:00:00Z",
      proxyRunning: false,
      proxyPort: 15721,
      loopbackReachable: false,
      loopbackConflict: null,
      systemProxyDetected: "pac:http://127.0.0.1:7890/proxy.pac",
      preferredOrigin: null,
      wsProbeOk: null,
      wsProbeLatencyMs: null,
      wsProbeError: null,
      origins: [],
      summary: "PAC only",
    } satisfies NetworkSelfCheckReport);

    const user = userEvent.setup();
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    render(<NetworkSelfCheckPanel variant="card" />, { wrapper });
    await user.click(screen.getByTestId("network-self-check-run"));
    expect(
      await screen.findByText(
        /luchikey\.networkSelfCheck\.pacOnlyHint|PAC 自动代理/,
      ),
    ).toBeInTheDocument();
  });
});

describe("P2-3 relayAccountApi.createKey forwards allowedModels atomically", () => {
  it("includes allowedModels in relay_key_create payload when non-empty", async () => {
    invokeMock.mockResolvedValue({
      id: 9,
      name: "k",
      key: "sk-1",
      status: "active",
    });
    await relayAccountApi.createKey({
      name: "restricted",
      groupId: 1,
      requestId: "req-1",
      allowedModels: ["claude-sonnet-4-6", "deepseek-chat"],
    });
    expect(invokeMock).toHaveBeenCalledWith("relay_key_create", {
      input: expect.objectContaining({
        name: "restricted",
        groupId: 1,
        requestId: "req-1",
        allowedModels: ["claude-sonnet-4-6", "deepseek-chat"],
      }),
    });
  });
});
