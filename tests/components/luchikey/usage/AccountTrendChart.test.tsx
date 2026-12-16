import type { ReactNode } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) => (
      <div style={{ width: 600, height: 200 }}>{children}</div>
    ),
  };
});

import {
  AccountTrendChart,
  type TrendChartPoint,
} from "@/components/luchikey/usage/AccountTrendChart";

beforeAll(async () => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  await i18n.changeLanguage("zh");
});

const rows: TrendChartPoint[] = [
  {
    key: "2026-12-01",
    label: "12/1",
    detailLabel: "12月1日",
    input: 600,
    output: 200,
    cacheWrite: 100,
    cacheRead: 300,
    totalTokens: 1200,
    cacheRate: 0.3,
    cacheRatePercent: 30,
    actualCost: 0.05,
    standardCost: 0.08,
    requests: 4,
  },
];

describe("AccountTrendChart", () => {
  it("renders legend buttons for tokens, keeps at least one active, and updates sr-only table", async () => {
    const user = userEvent.setup();
    render(
      <AccountTrendChart rows={rows} metric="tokens" ariaLabel="Tokens趋势" />,
    );

    const inputBtn = screen.getByRole("button", { name: "输入" });
    const outputBtn = screen.getByRole("button", { name: "输出" });
    const writeBtn = screen.getByRole("button", { name: "写缓存" });
    const readBtn = screen.getByRole("button", { name: "读缓存" });
    expect(inputBtn).toHaveAttribute("aria-pressed", "true");

    await user.click(inputBtn);
    expect(inputBtn).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.queryByRole("columnheader", { name: "输入" }),
    ).not.toBeInTheDocument();

    await user.click(outputBtn);
    await user.click(writeBtn);
    expect(readBtn).toBeDisabled();
  });

  it("renders actual and standard columns in sr-only table for cost metric", () => {
    render(
      <AccountTrendChart rows={rows} metric="cost" ariaLabel="花费趋势" />,
    );
    expect(
      screen.getByRole("columnheader", { name: "实际花费" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "标准价" }),
    ).toBeInTheDocument();
  });
});
