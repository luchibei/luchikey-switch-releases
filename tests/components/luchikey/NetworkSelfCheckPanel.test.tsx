import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { NetworkSelfCheckReport } from "@/lib/api/networkSelfCheck";
import { formatDateTime } from "@/lib/luchikey/format";
import {
  getRawPreferredRelayOrigin,
  resetPreferredRelayOriginForTests,
} from "@/lib/luchikey/preferredRelayOrigin";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../utils/testQueryClient";

const runNetworkSelfCheckMock = vi.hoisted(() => vi.fn());
const relayCallMock = vi.hoisted(() => vi.fn());
const setPreferredOriginMock = vi.hoisted(() => vi.fn());
const proxyApiMock = vi.hoisted(() => ({
  startProxyServer: vi.fn(),
  getGlobalProxyConfig: vi.fn(),
  updateGlobalProxyConfig: vi.fn(),
}));
const copyTextMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/networkSelfCheck", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/networkSelfCheck")>()),
  runNetworkSelfCheck: runNetworkSelfCheckMock,
}));
vi.mock("@/lib/api/relayGateway", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayGateway")>()),
  relayCall: relayCallMock,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayAccount")>();
  return {
    ...actual,
    relayAccountApi: {
      ...actual.relayAccountApi,
      setPreferredOrigin: setPreferredOriginMock,
    },
  };
});
vi.mock("@/lib/api/proxy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/proxy")>();
  return {
    ...actual,
    proxyApi: {
      ...actual.proxyApi,
      ...proxyApiMock,
    },
  };
});
vi.mock("@/lib/clipboard", () => ({
  copyText: copyTextMock,
}));

import { NetworkSelfCheckPanel } from "@/components/luchikey/NetworkSelfCheckPanel";

const REPORT: NetworkSelfCheckReport = {
  checkedAt: "2026-12-20T12:34:56Z",
  proxyRunning: true,
  proxyPort: 15721,
  loopbackReachable: true,
  loopbackConflict: null,
  systemProxyDetected: "pac:http://127.0.0.1/proxy.pac",
  wsProbeOk: true,
  wsProbeLatencyMs: 32,
  wsProbeError: null,
  preferredOrigin: "https://sub2api.luchi.cc",
  summary: "ok",
  origins: [
    {
      origin: "https://sub2api.luchi.cc",
      ok: true,
      statusCode: 200,
      latencyMs: 40,
      error: null,
    },
  ],
};

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  runNetworkSelfCheckMock.mockReset().mockResolvedValue(REPORT);
  relayCallMock.mockReset().mockRejectedValue(new Error("skip regional hint"));
  setPreferredOriginMock.mockReset().mockResolvedValue({ signedIn: true });
  resetPreferredRelayOriginForTests();
  proxyApiMock.startProxyServer
    .mockReset()
    .mockResolvedValue({ address: "127.0.0.1", port: 15721, started_at: "" });
  proxyApiMock.getGlobalProxyConfig.mockReset().mockResolvedValue({
    proxyEnabled: false,
    listenAddress: "127.0.0.1",
    listenPort: 15721,
    enableLogging: false,
  });
  proxyApiMock.updateGlobalProxyConfig.mockReset().mockResolvedValue(undefined);
  copyTextMock.mockReset().mockResolvedValue(undefined);
});

describe("NetworkSelfCheckPanel", () => {
  it("discards outdated repairs after a failed check and allows a fresh check", async () => {
    runNetworkSelfCheckMock
      .mockResolvedValueOnce({
        ...REPORT,
        proxyRunning: false,
        loopbackConflict: "port occupied",
      })
      .mockRejectedValueOnce(new Error("offline"));
    const user = userEvent.setup();
    render(<NetworkSelfCheckPanel />);
    const run = screen.getByTestId("network-self-check-run");
    await user.click(run);
    expect(
      await screen.findByTestId("network-self-check-switch-port"),
    ).toBeEnabled();

    await user.click(run);
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    expect(screen.queryByTestId("network-self-check-result")).toBeNull();
    expect(screen.queryByTestId("network-self-check-switch-port")).toBeNull();
    expect(run).toBeEnabled();
    await user.click(run);
    expect(
      await screen.findByTestId("network-self-check-result"),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(runNetworkSelfCheckMock).toHaveBeenCalledTimes(3);
  });

  it("reserves the next check for the completed repair", async () => {
    let finishStart!: () => void;
    proxyApiMock.startProxyServer.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishStart = resolve;
        }),
    );
    runNetworkSelfCheckMock.mockResolvedValueOnce({
      ...REPORT,
      proxyRunning: false,
      loopbackReachable: false,
    });
    const user = userEvent.setup();
    render(<NetworkSelfCheckPanel />);
    const run = screen.getByTestId("network-self-check-run");
    await user.click(run);
    await user.click(
      await screen.findByTestId("network-self-check-start-proxy"),
    );
    expect(run).toBeDisabled();
    await user.click(run);
    expect(runNetworkSelfCheckMock).toHaveBeenCalledTimes(1);
    finishStart();
    await waitFor(() => expect(run).toBeEnabled());
    expect(runNetworkSelfCheckMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("network-self-check-start-proxy")).toBeNull();
    expect(screen.getByTestId("network-self-check-result")).toBeVisible();
  });

  it("formats checkedAt with formatDateTime, spans PAC warning across two columns, and prevents concurrent runs", async () => {
    let resolveCheck!: (report: NetworkSelfCheckReport) => void;
    runNetworkSelfCheckMock.mockImplementationOnce(
      () =>
        new Promise<NetworkSelfCheckReport>((resolve) => {
          resolveCheck = resolve;
        }),
    );

    const user = userEvent.setup();
    render(<NetworkSelfCheckPanel />);

    const runBtn = screen.getByTestId("network-self-check-run");
    await user.click(runBtn);
    await user.click(runBtn);
    expect(runNetworkSelfCheckMock).toHaveBeenCalledTimes(1);

    resolveCheck(REPORT);
    const result = await screen.findByTestId("network-self-check-result");
    const formatted = formatDateTime(REPORT.checkedAt, i18n.language);
    expect(result).toHaveTextContent(formatted);
    // 不直接展示裸 UTC RFC3339 文本（保留在 title 属性）
    expect(screen.queryByText(REPORT.checkedAt)).toBeNull();
    expect(screen.getByTitle(REPORT.checkedAt)).toHaveTextContent(formatted);

    const pacWarning = result.querySelector(".sm\\:col-span-2");
    expect(pacWarning).not.toBeNull();
    await waitFor(() => expect(runBtn).toBeEnabled());
  });

  it("offers 1-click pin mirror, start proxy, free-port switch on conflict, and sanitized summary copy (M3-05/M3-06)", async () => {
    const user = userEvent.setup();
    runNetworkSelfCheckMock.mockResolvedValue({
      ...REPORT,
      proxyRunning: false,
      loopbackReachable: false,
      loopbackConflict: "port 15721 occupied by another app",
      systemProxyDetected: "http://user:secretpass@127.0.0.1:7890",
    });

    render(<NetworkSelfCheckPanel />);
    await user.click(screen.getByTestId("network-self-check-run"));
    await screen.findByTestId("network-self-check-result");

    // 1. Pin recommended mirror
    await user.click(screen.getByTestId("network-self-check-pin-mirror"));
    await waitFor(() =>
      expect(setPreferredOriginMock).toHaveBeenCalledWith(
        "https://sub2api.luchi.cc",
      ),
    );

    // 2. Rendered UI and copied diagnostic summary both strip proxy credentials
    expect(
      screen.getByTestId("network-self-check-result"),
    ).not.toHaveTextContent("secretpass");
    await user.click(screen.getByTestId("network-self-check-copy-summary"));
    await waitFor(() => expect(copyTextMock).toHaveBeenCalledTimes(1));
    const copied = copyTextMock.mock.calls[0][0] as string;
    expect(copied).toContain("http://***@127.0.0.1:7890");
    expect(copied).not.toContain("secretpass");

    // 3. Auto-pick free port on loopback conflict (skips bound 15722 and succeeds on 15723)
    proxyApiMock.startProxyServer
      .mockRejectedValueOnce(new Error("BindFailed: address already in use"))
      .mockResolvedValueOnce({
        address: "127.0.0.1",
        port: 15723,
        started_at: "",
      });
    await user.click(screen.getByTestId("network-self-check-switch-port"));
    await waitFor(() =>
      expect(proxyApiMock.updateGlobalProxyConfig).toHaveBeenCalledWith(
        expect.objectContaining({ listenPort: 15723 }),
      ),
    );
  });

  it("offers 1-click start proxy when proxy is stopped without loopback conflict", async () => {
    const user = userEvent.setup();
    runNetworkSelfCheckMock.mockResolvedValue({
      ...REPORT,
      proxyRunning: false,
      loopbackReachable: false,
      loopbackConflict: null,
    });

    render(<NetworkSelfCheckPanel />);
    await user.click(screen.getByTestId("network-self-check-run"));
    await screen.findByTestId("network-self-check-result");

    await user.click(screen.getByTestId("network-self-check-start-proxy"));
    await waitFor(() =>
      expect(proxyApiMock.startProxyServer).toHaveBeenCalledTimes(1),
    );
  });

  it("syncs module preferredRelayOrigin and cached status immediately after pinning a mirror", async () => {
    const nextStatus = {
      signedIn: true,
      preferredOrigin: "https://sub2api.luchi.cc",
      effectiveOrigin: "https://sub2api.luchi.cc",
    };
    setPreferredOriginMock.mockResolvedValueOnce(nextStatus);
    const client = createTestQueryClient();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <NetworkSelfCheckPanel />
      </QueryClientProvider>,
    );

    await user.click(screen.getByTestId("network-self-check-run"));
    await user.click(
      await screen.findByTestId("network-self-check-pin-mirror"),
    );

    await waitFor(() => {
      expect(getRawPreferredRelayOrigin()).toBe("https://sub2api.luchi.cc");
      expect(client.getQueryData(relayQueryKeys.status)).toEqual(nextStatus);
    });
  });
});
