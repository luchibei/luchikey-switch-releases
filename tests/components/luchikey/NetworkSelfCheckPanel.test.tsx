import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { NetworkSelfCheckReport } from "@/lib/api/networkSelfCheck";
import { formatDateTime } from "@/lib/luchikey/format";

const runNetworkSelfCheckMock = vi.hoisted(() => vi.fn());
const relayCallMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/networkSelfCheck", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/networkSelfCheck")>()),
  runNetworkSelfCheck: runNetworkSelfCheckMock,
}));
vi.mock("@/lib/api/relayGateway", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayGateway")>()),
  relayCall: relayCallMock,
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
});

describe("NetworkSelfCheckPanel", () => {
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
});
