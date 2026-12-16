import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { EditKeyDialog } from "@/components/luchikey/keys/EditKeyDialog";

const keyEditApi = vi.hoisted(() => ({ detail: vi.fn(), update: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/api/relayKeyEdit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayKeyEdit")>()),
  keyEditApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({ reportError: vi.fn() }),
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
    id: 5,
    key: "sk-test-0005",
    name: "旧 Key",
    groupId: 3,
    groupIds: [3],
    status: "active",
    quota: 10,
    quotaUsed: 4,
    expiresAt: null,
    rateLimit5h: 0,
    usage5h: 0,
    reset5hAt: null,
    rateLimit1d: 0,
    usage1d: 0,
    rateLimit7d: 0,
    usage7d: 0,
    group,
    ...overrides,
  };
}

function renderEdit(apiKey: RelayApiKey) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <EditKeyDialog
        apiKey={apiKey}
        groups={[group]}
        inUseBy={[]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  keyEditApi.detail.mockResolvedValue({
    ipWhitelist: [],
    ipBlacklist: [],
    concurrencyLimit: 0,
    groupId: 3,
    groupIds: [3],
  });
  keyEditApi.update.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("EditKeyDialog recovery and limit usage", () => {
  it("shows the used-up banner without a status switch and saves without status", async () => {
    const user = userEvent.setup();
    renderEdit(
      makeKey({ status: "quota_exhausted", quota: 10, quotaUsed: 10 }),
    );
    const dialog = await screen.findByTestId("lk-edit-key-dialog");
    await within(dialog).findByLabelText("名称");

    expect(within(dialog).getByRole("status")).toHaveTextContent(/额度已用完/);
    expect(within(dialog).queryByRole("button", { name: "停用" })).toBeNull();

    const quotaInput = within(dialog).getByLabelText("额度上限（¥ / $ 1:1）");
    await user.clear(quotaInput);
    await user.type(quotaInput, "20");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(keyEditApi.update).toHaveBeenCalledWith(5, { quota: 20 }),
    );
  });

  it("shows the expired banner", async () => {
    renderEdit(makeKey({ expiresAt: "2020-01-01T00:00:00Z" }));
    const dialog = await screen.findByTestId("lk-edit-key-dialog");
    await within(dialog).findByLabelText("名称");
    expect(within(dialog).getByRole("status")).toHaveTextContent(/已过期/);
  });

  it("resets from the quota field without losing unsaved edits", async () => {
    const user = userEvent.setup();
    renderEdit(makeKey({ quota: 10, quotaUsed: 4 }));
    const dialog = await screen.findByTestId("lk-edit-key-dialog");
    const nameInput = await within(dialog).findByLabelText("名称");
    await user.clear(nameInput);
    await user.type(nameInput, "新名字");

    await user.click(within(dialog).getByRole("button", { name: "清零…" }));
    const resetDialog = await screen.findByTestId("lk-reset-key-usage-dialog");
    await user.click(within(resetDialog).getByRole("button", { name: "清零" }));
    await waitFor(() =>
      expect(keyEditApi.update).toHaveBeenCalledWith(5, { resetQuota: true }),
    );
    expect(within(dialog).getByLabelText("名称")).toHaveValue("新名字");
  });

  it("opens 更多设置 when a window is at 80%", async () => {
    renderEdit(makeKey({ rateLimit5h: 10, usage5h: 8 }));
    const dialog = await screen.findByTestId("lk-edit-key-dialog");
    await within(dialog).findByLabelText("名称");
    expect(
      within(dialog).getByRole("button", { name: /更多设置/ }),
    ).toHaveAttribute("aria-expanded", "true");
  });
});
