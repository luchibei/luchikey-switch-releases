import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const copyText = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/clipboard", () => ({ copyText }));
vi.mock("@/lib/toast", () => ({ toast }));

import { UsageApiGuideDialog } from "@/components/luchikey/usage/UsageApiGuideDialog";

beforeAll(async () => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  await i18n.changeLanguage("zh");
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({ signedIn: true });
  usageApi.publicSettings.mockReset().mockResolvedValue({
    apiBaseUrl: "https://api.example.com",
  });
  copyText.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
});

describe("UsageApiGuideDialog", () => {
  it("renders endpoint URL, curl/python examples, and copies text", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageApiGuideDialog open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("GET https://api.example.com/v1/usage/records"),
    ).toBeInTheDocument();
    expect(screen.getByText(/\$LUCHIKEY_API_KEY/)).toBeInTheDocument();
    expect(screen.queryByText(/SUB2API_KEY/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Python" }));
    expect(
      screen.getByText(
        /os\.environ\.get\("LUCHIKEY_USAGE_URL", "https:\/\/api\.example\.com\/v1\/usage\/records"\)/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/SUB2API_USAGE_URL/)).not.toBeInTheDocument();

    const copyButtons = screen.getAllByRole("button", { name: "复制" });
    await user.click(copyButtons[0]!);
    expect(copyText).toHaveBeenCalledWith(
      "https://api.example.com/v1/usage/records",
    );
    expect(toast.success).toHaveBeenCalledWith("已复制");
  });

  it("maps LuchiKey endpoint through active mirror effectiveOrigin, shows Windows curl note, and guards null cursor in python snippet", async () => {
    relayAccountApi.status.mockResolvedValue({
      signedIn: true,
      effectiveOrigin: "https://sub2api.luchikey.cn",
    });
    usageApi.publicSettings.mockResolvedValue({
      apiBaseUrl: "https://sub2api.luchi.cc",
    });

    const user = userEvent.setup();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageApiGuideDialog open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(
        "GET https://sub2api.luchikey.cn/v1/usage/records",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/curl\.exe/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Python" }));
    expect(
      screen.getByText(
        /os\.environ\.get\("LUCHIKEY_USAGE_URL", "https:\/\/sub2api\.luchikey\.cn\/v1\/usage\/records"\)/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/not next_cursor or next_cursor == cursor/),
    ).toBeInTheDocument();
  });
});
