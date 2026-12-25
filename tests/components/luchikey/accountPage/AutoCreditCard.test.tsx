import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const fetchAutoCredit = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayBilling", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayBilling")>()),
  fetchAutoCredit,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    reportError,
  }),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import {
  ACCOUNT_AUTO_CREDIT_QUERY_KEY,
  AutoCreditCard,
} from "@/components/luchikey/accountPage/AutoCreditCard";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  fetchAutoCredit.mockReset();
  reportError.mockReset();
  toast.error.mockReset();
});

describe("AutoCreditCard", () => {
  it("reports loadMore errors via toast and reportError, and resets paginated entries on cache refresh", async () => {
    const user = userEvent.setup();
    fetchAutoCredit
      .mockResolvedValueOnce({
        enabled: true,
        outstanding: 5,
        entries: [
          {
            id: 10,
            amount: 5,
            status: "pending",
            createdAt: "2026-12-20T08:00:00Z",
            settledAt: null,
          },
        ],
        hasMore: true,
        nextBeforeId: 10,
      })
      .mockRejectedValueOnce({
        kind: "server",
        status: 500,
        message: "boom",
      })
      .mockResolvedValueOnce({
        enabled: true,
        outstanding: 5,
        entries: [
          {
            id: 9,
            amount: 2,
            status: "settled",
            createdAt: "2026-12-19T08:00:00Z",
            settledAt: "2026-12-19T09:00:00Z",
          },
        ],
        hasMore: false,
        nextBeforeId: null,
      })
      .mockResolvedValueOnce({
        enabled: true,
        outstanding: 1,
        entries: [
          {
            id: 11,
            amount: 1,
            status: "pending",
            createdAt: "2026-12-21T08:00:00Z",
            settledAt: null,
          },
        ],
        hasMore: false,
        nextBeforeId: null,
      });

    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      user: { id: 7 },
    });

    render(
      <QueryClientProvider client={client}>
        <AutoCreditCard />
      </QueryClientProvider>,
    );

    const card = await screen.findByTestId("lk-account-auto-credit");
    await user.click(within(card).getByRole("button", { name: "查看记录" }));

    // First loadMore fails -> toast + reportError
    await user.click(within(card).getByRole("button", { name: "加载更多" }));
    await waitFor(() => expect(reportError).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("加载更多信用额度记录失败"),
    );

    // Second loadMore succeeds -> appends entry id 9 ($2.00)
    await user.click(within(card).getByRole("button", { name: "加载更多" }));
    const list = within(card).getByTestId("lk-account-auto-credit-list");
    await waitFor(() => expect(list).toHaveTextContent("$2.00"));
    expect(list).toHaveTextContent("$5.00");

    // Query cache refresh updates dataUpdatedAt -> clears stale extraEntries ($2.00)
    await client.invalidateQueries({ queryKey: ACCOUNT_AUTO_CREDIT_QUERY_KEY });
    await waitFor(() => expect(list).toHaveTextContent("$1.00"));
    expect(list).not.toHaveTextContent("$2.00");
    expect(list).not.toHaveTextContent("$5.00");
  });
});
