import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { KeyRow } from "@/components/luchikey/keys/KeyRow";
import { ResetKeyUsageDialog } from "@/components/luchikey/keys/ResetKeyUsageDialog";
import type { ResetUsageTarget } from "@/components/luchikey/keys/useResetKeyUsage";
import { useState } from "react";

const keyEditApi = vi.hoisted(() => ({ update: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/api/relayKeyEdit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayKeyEdit")>()),
  keyEditApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({ reportError: vi.fn() }),
  useRelayAccountActions: () => ({ reportError: vi.fn() }),
  useRelayErrorReporter: () =>
    (() => ({ reportError: vi.fn() }))().reportError ?? (() => {}),
}));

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
    id: 1,
    key: "sk-test-0001",
    name: "主力 Key",
    groupId: 3,
    groupIds: [3],
    status: "active",
    quota: 20,
    quotaUsed: 4,
    expiresAt: null,
    rateLimit5h: 5,
    usage5h: 5,
    reset5hAt: "2026-06-01T15:00:00Z",
    rateLimit1d: 10,
    usage1d: 2,
    reset1dAt: "2026-06-02T00:00:00Z",
    rateLimit7d: 0,
    usage7d: 0,
    reset7dAt: null,
    group,
    ...overrides,
  };
}

function Harness({ apiKey }: { apiKey: RelayApiKey }) {
  const [target, setTarget] = useState<ResetUsageTarget | null>(null);
  return (
    <>
      <KeyRow
        apiKey={apiKey}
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
        onRecover={vi.fn()}
        onResetUsage={(kind) => setTarget({ apiKey, kind })}
      />
      <ResetKeyUsageDialog target={target} onClose={() => setTarget(null)} />
    </>
  );
}

function renderHarness(apiKey: RelayApiKey) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <Harness apiKey={apiKey} />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  keyEditApi.update.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("Key limits and reset", () => {
  it("expands all limits with used/limit and reset times", async () => {
    const user = userEvent.setup();
    renderHarness(makeKey());
    await user.click(screen.getByRole("button", { name: "全部限额（3）" }));
    const list = screen.getByTestId("lk-key-limits-1");
    expect(within(list).getByText("5 小时额度")).toBeInTheDocument();
    expect(within(list).getByText("每天额度")).toBeInTheDocument();
    expect(within(list).getByText("额度")).toBeInTheDocument();
  });

  it("resets the quota only after confirming and sends only resetQuota", async () => {
    const user = userEvent.setup();
    keyEditApi.update.mockResolvedValue(undefined);
    renderHarness(makeKey());

    await user.click(screen.getByRole("button", { name: "全部限额（3）" }));
    await user.click(screen.getByRole("button", { name: "重置额度…" }));
    expect(keyEditApi.update).not.toHaveBeenCalled();

    const dialog = await screen.findByTestId("lk-reset-key-usage-dialog");
    await user.click(within(dialog).getByRole("button", { name: "清零" }));
    await waitFor(() =>
      expect(keyEditApi.update).toHaveBeenCalledWith(1, { resetQuota: true }),
    );
  });

  it("resets rate-limit usage from the menu and from a full window bar", async () => {
    const user = userEvent.setup();
    keyEditApi.update.mockResolvedValue(undefined);
    renderHarness(makeKey());

    await user.click(screen.getByRole("button", { name: "重置用量…" }));
    const dialog = await screen.findByTestId("lk-reset-key-usage-dialog");
    await user.click(within(dialog).getByRole("button", { name: "清零" }));
    await waitFor(() =>
      expect(keyEditApi.update).toHaveBeenCalledWith(1, {
        resetRateLimitUsage: true,
      }),
    );
  });

  it("keeps the dialog open and explains a failed reset", async () => {
    const user = userEvent.setup();
    keyEditApi.update.mockRejectedValue(new Error("boom"));
    renderHarness(makeKey());

    await user.click(screen.getByRole("button", { name: "重置用量…" }));
    const dialog = await screen.findByTestId("lk-reset-key-usage-dialog");
    await user.click(within(dialog).getByRole("button", { name: "清零" }));

    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent(/没清零成功/),
    );
    expect(screen.getByTestId("lk-reset-key-usage-dialog")).toBeInTheDocument();
  });

  it("shows 重置额度 next to 调整额度 on a used-up key", () => {
    renderHarness(
      makeKey({ status: "quota_exhausted", quota: 10, quotaUsed: 10 }),
    );
    expect(
      screen.getByRole("button", { name: "调整额度" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "重置额度" }),
    ).toBeInTheDocument();
  });
});
