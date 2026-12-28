import { beforeAll, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { createTestQueryClient } from "../../../utils/testQueryClient";

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({ reportError: vi.fn() }),
  useRelayAccountActions: () => ({ reportError: vi.fn() }),
  useRelayErrorReporter: () =>
    (() => ({ reportError: vi.fn() }))().reportError ?? (() => {}),
}));

vi.mock("@/components/luchikey/keys/KeyRowActions", async (importOriginal) => ({
  // 行的右键菜单、菜单操作照用真的，只把右上角那排按钮换成占位
  ...(await importOriginal<
    typeof import("@/components/luchikey/keys/KeyRowActions")
  >()),
  KeyRowActions: () => <div data-testid="key-row-actions" />,
}));

import { KeyRow } from "@/components/luchikey/keys/KeyRow";

const GROUPS: RelayGroup[] = [
  {
    id: 10,
    name: "Claude 订阅组",
    description: "",
    platform: "anthropic",
    rateMultiplier: 1,
    subscriptionType: "subscription",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
  },
];

const BASE_KEY: RelayApiKey = {
  id: 42,
  key: "sk-sub-test-key-0001",
  name: "订阅测试 Key",
  groupId: 10,
  groupIds: [10],
  status: "active",
  quota: 0,
  quotaUsed: 0,
  expiresAt: "2020-01-01T00:00:00Z",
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

describe("KeyRow subscription, expiry, and concurrency badges", () => {
  it("shows subscription group pill, expired pill, and active/waiting concurrency badges", () => {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <KeyRow
          apiKey={BASE_KEY}
          groups={GROUPS}
          usage={undefined}
          concurrency={{ id: 42, currentConcurrency: 3, currentWaiting: 2 }}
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

    expect(screen.getByText("订阅")).toBeInTheDocument();
    expect(screen.getByText("已过期")).toBeInTheDocument();
    expect(screen.getByText("并发 3")).toBeInTheDocument();
    expect(screen.getByText("排队 2")).toBeInTheDocument();
  });
});
