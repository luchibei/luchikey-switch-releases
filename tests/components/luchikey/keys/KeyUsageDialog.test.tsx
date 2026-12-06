import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const usageApi = vi.hoisted(() => ({ keyDaily: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));

vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));

import { KeyUsageDialog } from "@/components/luchikey/keys/KeyUsageDialog";

const KEY: RelayApiKey = {
  id: 5,
  key: "sk-test",
  name: "我的电脑",
  groupId: 3,
  groupIds: null,
  status: "active",
  quota: 0,
  quotaUsed: 0,
  expiresAt: null,
  rateLimit5h: 0,
  usage5h: 0,
  reset5hAt: null,
  rateLimit1d: 0,
  usage1d: 0,
  rateLimit7d: 0,
  usage7d: 0,
  group: null,
};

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
  // 网关只给有用量的日子：中间空着的要补成 0
  usageApi.keyDaily.mockReset().mockResolvedValue({
    days: [
      { date: "2026-10-26", requests: 3, totalTokens: 1500, actualCost: 0.25 },
      { date: "2026-11-24", requests: 7, totalTokens: 2500, actualCost: 1.5 },
    ],
    startDate: "2026-10-26",
    endDate: "2026-11-24",
  });
});

describe("KeyUsageDialog", () => {
  it("shows thirty days of spending with totals, today last", async () => {
    const user = userEvent.setup();
    const onViewRecords = vi.fn();
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <KeyUsageDialog
          apiKey={KEY}
          onClose={vi.fn()}
          onViewRecords={onViewRecords}
        />
      </QueryClientProvider>,
    );
    const dialog = await screen.findByRole("dialog", { name: "Key 用量" });
    expect(
      within(dialog).getByText("「我的电脑」近 30 天"),
    ).toBeInTheDocument();
    expect(await within(dialog).findByText("10")).toBeInTheDocument();
    expect(within(dialog).getByText("4K")).toBeInTheDocument();
    expect(within(dialog).getByText("$1.75")).toBeInTheDocument();
    const chart = within(dialog).getByRole("img", {
      name: /^近 30 天每天的花费：/,
    });
    // 30 根柱子：第一天、中间补的 0、最后是「今天」；读屏念完整的「10月26日」，不念「10/26」
    expect(chart.getAttribute("aria-label")).toMatch(
      /^近 30 天每天的花费：10月26日 \$0\.2500/,
    );
    expect(chart.getAttribute("aria-label")).toMatch(/今天 \$1\.50$/);
    expect(usageApi.keyDaily).toHaveBeenCalledWith(5, expect.any(String));

    await user.click(
      within(dialog).getByRole("button", { name: "在用量页看明细" }),
    );
    expect(onViewRecords).toHaveBeenCalledWith(KEY);
  });
});
