import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const trafficApi = vi.hoisted(() => ({
  report: vi.fn(),
  keys: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));

vi.mock("@/lib/api/relayTraffic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayTraffic")>()),
  trafficApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) => (
      <div style={{ width: 600, height: 180 }}>{children}</div>
    ),
  };
});

import { UsageTrafficPanel } from "@/components/luchikey/usage/UsageTrafficPanel";

const sampleReport = (patch: Record<string, unknown> = {}) => ({
  uploadBytes: 1024,
  downloadBytes: 2048,
  totalBytes: 3072,
  requests: 1,
  items: [
    {
      eventId: "evt-1",
      apiKeyId: 5,
      requestId: "req-1",
      endpoint: "/v1/messages",
      method: "POST",
      startedAt: "2026-12-01T10:00:00Z",
      uploadBytes: 1024,
      downloadBytes: 2048,
      statusCode: 200,
      outcome: "completed",
      requestComplete: false,
    },
  ],
  trend: [
    {
      bucket: "2026-12-01",
      uploadBytes: 1024,
      downloadBytes: 2048,
      totalBytes: 3072,
      requests: 1,
    },
  ],
  hasMore: true,
  nextCursor: "cur-2",
  period: "month",
  start: "2026-11-30T16:00:00Z",
  end: "2026-12-31T16:00:00Z",
  timezone: "Asia/Shanghai",
  recordedSince: "2026-12-01T00:00:00Z",
  ...patch,
});

beforeAll(async () => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  await i18n.changeLanguage("zh");
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({ signedIn: true });
  trafficApi.report.mockReset();
  trafficApi.keys
    .mockReset()
    .mockResolvedValue([{ id: 5, name: "主密钥", deleted: false }]);
});

describe("UsageTrafficPanel", () => {
  it("renders totals, partial read, cursor pagination, and resets once on Invalid cursor", async () => {
    trafficApi.report.mockImplementation(async (q) => {
      if (q.view === "summary") return sampleReport();
      if (q.cursor === "cur-2") {
        throw { kind: "invalidRequest", message: "Invalid cursor" };
      }
      return sampleReport();
    });

    const user = userEvent.setup();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageTrafficPanel />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(/2026-12-01 — 2026-12-31 · Asia\/Shanghai/),
    ).toBeInTheDocument();
    expect(screen.getByText("请求体未完整读取")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() => {
      expect(screen.getByText("第 1 页")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "年" }));
    expect(
      await screen.findByText(/每柱为该月上传与下载流量之和/),
    ).toBeInTheDocument();
  });
});
