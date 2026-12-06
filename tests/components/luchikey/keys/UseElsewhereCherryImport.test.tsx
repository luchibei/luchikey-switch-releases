import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { UseElsewhereDialog } from "@/components/luchikey/keys/UseElsewhereDialog";

const openCherryStudioImport = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/api/cherryImport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/cherryImport")>();
  return { ...actual, openCherryStudioImport };
});

vi.mock("@/lib/toast", () => ({ toast }));

const mockGroups: RelayGroup[] = [
  {
    id: 1,
    name: "OpenAI",
    description: "",
    platform: "openai",
    rateMultiplier: 1,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
    peakRateEnabled: false,
    allowImageGeneration: false,
  },
  {
    id: 2,
    name: "Claude",
    description: "",
    platform: "anthropic",
    rateMultiplier: 1,
    subscriptionType: "standard",
    claudeCodeOnly: true,
    allowMessagesDispatch: true,
    peakRateEnabled: false,
    allowImageGeneration: false,
  },
];

const baseKey: RelayApiKey = {
  id: 10,
  key: "sk-cherry-test-0123456789",
  name: "测试 Key",
  groupId: 1,
  groupIds: [1],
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
  group: mockGroups[0],
};

function renderDialog(apiKey: RelayApiKey | null) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <UseElsewhereDialog
        apiKey={apiKey}
        groups={mockGroups}
        onClose={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

describe("UseElsewhereDialog Cherry Studio import", () => {
  beforeAll(() => {
    i18n.addResourceBundle(
      "zh",
      "translation",
      EDITION_MESSAGES.zh,
      true,
      true,
    );
  });

  beforeEach(() => {
    openCherryStudioImport.mockReset();
    toast.success.mockReset();
    toast.error.mockReset();
  });

  it("imports the key into Cherry Studio and shows a success toast", async () => {
    const user = userEvent.setup();
    openCherryStudioImport.mockResolvedValue(true);

    renderDialog(baseKey);
    const dialog = await screen.findByTestId("lk-key-elsewhere-dialog");
    await user.click(
      within(dialog).getByRole("tab", { name: "Cherry Studio" }),
    );
    const banner = within(dialog).getByTestId("lk-cherry-import-banner");

    await user.click(
      within(banner).getByRole("button", { name: "一键导入 Cherry Studio" }),
    );

    await waitFor(() =>
      expect(openCherryStudioImport).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "luchikey-openai",
          type: "openai",
          apiKey: baseKey.key,
        }),
      ),
    );
    expect(toast.success).toHaveBeenCalledWith("已请求打开 Cherry Studio");
  });

  it("shows an error toast when Cherry Studio import fails", async () => {
    const user = userEvent.setup();
    openCherryStudioImport.mockRejectedValue(new Error("protocol failed"));

    renderDialog({ ...baseKey, groupIds: [1, 2] });
    const dialog = await screen.findByTestId("lk-key-elsewhere-dialog");
    await user.click(
      within(dialog).getByRole("tab", { name: "Cherry Studio" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "一键导入 Cherry Studio" }),
    );

    await waitFor(() =>
      expect(openCherryStudioImport).toHaveBeenCalledWith(
        expect.objectContaining({
          name: expect.stringContaining("(openai)"),
        }),
      ),
    );
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("没打开 Cherry Studio："),
    );
  });

  it("hides the Cherry Studio import banner when the key has no group", async () => {
    renderDialog({ ...baseKey, groupId: null, groupIds: [], group: null });
    const dialog = await screen.findByTestId("lk-key-elsewhere-dialog");
    expect(within(dialog).queryByTestId("lk-cherry-import-banner")).toBeNull();
  });
});
