import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import type { UseQueryResult } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { UsageSnapshot, UsageStats } from "@/lib/api/relayUsage";
import { UsageBreakdown } from "@/components/luchikey/usage/UsageBreakdown";

beforeAll(async () => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  await i18n.changeLanguage("zh");
});

afterEach(() => localStorage.clear());

const models = Array.from({ length: 10 }, (_, idx) => ({
  name: `model-${idx + 1}`,
  requests: 10 - idx,
  totalTokens: (10 - idx) * 100,
  standardCost: (10 - idx) * 0.2,
  actualCost: (10 - idx) * 0.1,
}));

const snapshotQuery = {
  data: { trend: [], models, groups: [] },
  isError: false,
  isFetching: false,
  refetch: vi.fn(),
} as unknown as UseQueryResult<UsageSnapshot, unknown>;

const statsQuery = {
  data: {
    requests: 10,
    inputTokens: 100,
    outputTokens: 50,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 150,
    standardCost: 2,
    actualCost: 1,
    averageDurationMs: 500,
    endpoints: [
      {
        name: "/v1/messages",
        requests: 10,
        totalTokens: 150,
        standardCost: 2,
        actualCost: 1,
      },
    ],
  },
  isError: false,
  isFetching: false,
  refetch: vi.fn(),
} as unknown as UseQueryResult<UsageStats, unknown>;

describe("UsageBreakdown", () => {
  it("expands all items and switches to sortable table persisted in localStorage", async () => {
    const user = userEvent.setup();
    render(<UsageBreakdown snapshot={snapshotQuery} stats={statsQuery} />);

    expect(screen.getByText("其余 2 项")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "展开全部（10 项）" }));
    expect(screen.getByText("model-10")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "收起" }));
    expect(screen.queryByText("model-10")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "表格" }));
    expect(localStorage.getItem("luchikey-usage-breakdown-view")).toBe("table");
    const reqHeader = screen.getByRole("columnheader", { name: "请求" });
    await user.click(screen.getByRole("button", { name: "请求" }));
    expect(reqHeader).toHaveAttribute("aria-sort", "descending");
  });

  it("collapses expanded bar list when switching dimension or filterKey", async () => {
    const user = userEvent.setup();
    const groupItems = Array.from({ length: 10 }, (_, idx) => ({
      id: idx + 1,
      name: `group-${idx + 1}`,
      requests: 10 - idx,
      totalTokens: (10 - idx) * 100,
      standardCost: (10 - idx) * 0.2,
      actualCost: (10 - idx) * 0.1,
    }));
    const snapWithGroups = {
      ...snapshotQuery,
      data: { trend: [], models, groups: groupItems },
    } as unknown as UseQueryResult<UsageSnapshot, unknown>;

    const { rerender } = render(
      <UsageBreakdown
        snapshot={snapWithGroups}
        stats={statsQuery}
        filterKey="f1"
      />,
    );

    await user.click(screen.getByRole("button", { name: "展开全部（10 项）" }));
    expect(screen.getByText("model-10")).toBeInTheDocument();

    // Switching dimension must collapse expanded state
    await user.click(screen.getByRole("button", { name: "分组" }));
    expect(screen.queryByText("group-10")).not.toBeInTheDocument();
    expect(screen.getByText("其余 2 项")).toBeInTheDocument();

    // Re-expand on groups, then change filterKey -> must collapse
    await user.click(screen.getByRole("button", { name: "展开全部（10 项）" }));
    expect(screen.getByText("group-10")).toBeInTheDocument();

    rerender(
      <UsageBreakdown
        snapshot={snapWithGroups}
        stats={statsQuery}
        filterKey="f2"
      />,
    );
    expect(screen.queryByText("group-10")).not.toBeInTheDocument();
  });

  it("shows top 8 rows by default in table view without nested max-h-[320px] scrollbar and expands all (A5)", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <UsageBreakdown snapshot={snapshotQuery} stats={statsQuery} />,
    );
    await user.click(screen.getByRole("button", { name: "表格" }));

    const tableWrapper = container.querySelector("table")?.parentElement;
    expect(tableWrapper?.className).toContain("overflow-x-auto");
    expect(tableWrapper?.className).not.toContain("max-h-[320px]");

    expect(screen.getByText("model-8")).toBeInTheDocument();
    expect(screen.queryByText("model-9")).toBeNull();
    expect(screen.queryByText("model-10")).toBeNull();

    await user.click(screen.getByRole("button", { name: "展开全部（10 项）" }));
    expect(screen.getByText("model-9")).toBeInTheDocument();
    expect(screen.getByText("model-10")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "收起" }));
    expect(screen.queryByText("model-10")).toBeNull();
  });
});
