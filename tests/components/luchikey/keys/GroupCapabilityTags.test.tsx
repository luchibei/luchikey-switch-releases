import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayGroup } from "@/lib/api/relayAccount";
import { GroupSelector } from "@/components/luchikey/keys/GroupSelector";
import { KeyFacts } from "@/components/luchikey/keys/KeyFacts";

vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi: {
    publicSettings: vi.fn(async () => ({ serverUtcOffset: "+08:00" })),
  },
}));

const richGroup: RelayGroup = {
  id: 3,
  name: "Claude 订阅",
  description: "",
  platform: "anthropic",
  rateMultiplier: 1,
  subscriptionType: "subscription",
  claudeCodeOnly: true,
  allowMessagesDispatch: false,
  peakRateEnabled: true,
  peakRateMultiplier: 1.5,
  peakStart: "18:00",
  peakEnd: "23:00",
  allowImageGeneration: true,
  fastMultiplier: 2,
  rpmLimit: 60,
  maxReasoningEffort: "high",
};

function wrap(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("GroupCapabilityTags", () => {
  it("shows the tags in GroupSelector options", () => {
    wrap(<GroupSelector groups={[richGroup]} value="3" onChange={vi.fn()} />);
    expect(screen.getByText("仅 Claude Code")).toBeInTheDocument();
    expect(screen.getByText("支持生图")).toBeInTheDocument();
    expect(screen.getByText("Fast ×2")).toBeInTheDocument();
    expect(screen.getByText("60 RPM")).toBeInTheDocument();
  });

  it("caps the key card to two tags plus +N with the rest in the title", () => {
    wrap(
      <KeyFacts
        groupText="Claude 订阅 · 1×"
        primaryGroup={richGroup}
        usable={["claude"]}
      />,
    );
    expect(screen.getByText("仅 Claude Code")).toBeInTheDocument();
    expect(screen.getByText("高峰 18:00–23:00 ×1.5")).toBeInTheDocument();
    const more = screen.getByText("+4");
    expect(more).toHaveAttribute("title", expect.stringContaining("支持生图"));
  });
});
