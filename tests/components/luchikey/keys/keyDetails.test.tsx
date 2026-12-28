import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({ reportError: vi.fn() }),
  useRelayAccountActions: () => ({ reportError: vi.fn() }),
  useRelayErrorReporter: () =>
    (() => ({ reportError: vi.fn() }))().reportError ?? (() => {}),
}));

import { KeyRow } from "@/components/luchikey/keys/KeyRow";

const group: RelayGroup = {
  id: 3,
  name: "Claude",
  description: "",
  platform: "anthropic",
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
};

function makeKey(overrides: Partial<RelayApiKey> = {}): RelayApiKey {
  return {
    id: 77,
    key: "sk-detail-77",
    name: "详情 Key",
    groupId: 3,
    groupIds: [3],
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
    createdAt: "2026-05-01T08:00:00Z",
    lastUsedAt: "2026-06-01T09:00:00Z",
    lastUsedIp: "203.0.113.8",
    ipWhitelist: ["203.0.113.8"],
    ipBlacklist: [],
    concurrencyLimit: 4,
    group,
    ...overrides,
  };
}

function renderRow(apiKey: RelayApiKey) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <KeyRow
        apiKey={apiKey}
        groups={[group]}
        usage={{ apiKeyId: 77, todayActualCost: 1.5, totalActualCost: 12.34 }}
        concurrency={{ id: 77, currentConcurrency: 4, currentWaiting: 5 }}
        queuePolicy={{ maxWaiting: 5, timeoutSeconds: 20 }}
        inUseBy={[]}
        applying={null}
        compact={false}
        onUseFor={vi.fn()}
        onDelete={vi.fn()}
        onEdit={vi.fn()}
        onShowUsage={vi.fn()}
        onToggleStatus={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("KeyDetails, IP shield, 30d spend and concurrency/queue pills", () => {
  it("expands the details with id, created, last used and IP", async () => {
    const user = userEvent.setup();
    renderRow(makeKey());

    await user.click(screen.getByRole("button", { name: "详情" }));
    const details = screen.getByTestId("lk-key-details-77");
    expect(within(details).getByText("#77")).toBeInTheDocument();
    expect(
      within(details).getByText("只允许：203.0.113.8"),
    ).toBeInTheDocument();
  });

  it("shows the shield only when the key has IP rules", () => {
    const { rerender } = renderRow(makeKey());
    expect(
      screen.getByLabelText("已设 IP 限制：只允许 1 个"),
    ).toBeInTheDocument();

    rerender(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <KeyRow
          apiKey={makeKey({ ipWhitelist: [], ipBlacklist: [] })}
          groups={[group]}
          usage={undefined}
          inUseBy={[]}
          applying={null}
          compact={false}
          onUseFor={vi.fn()}
          onDelete={vi.fn()}
          onEdit={vi.fn()}
          onShowUsage={vi.fn()}
          onToggleStatus={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByLabelText(/已设 IP 限制/)).toBeNull();
  });

  it("shows 近 30 天 under today's spend", () => {
    renderRow(makeKey());
    expect(screen.getByText(/近 30 天/)).toBeInTheDocument();
  });

  it("writes 并发 n/limit and 队列已满", () => {
    renderRow(makeKey());
    expect(screen.getByText("并发 4/4")).toBeInTheDocument();
    expect(screen.getByText("排队 5/5 · 队列已满")).toBeInTheDocument();
  });
});
