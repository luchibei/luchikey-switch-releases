import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

import { statusApi, type V3StatusData } from "@/lib/api/relayStatus";
import { V3Legend } from "@/components/luchikey/status/V3Legend";
import { V3StatusView } from "@/components/luchikey/status/V3StatusView";
import { LIVE_START, category, cell, component, v3Status } from "./v3Gateway";

afterEach(() => {
  vi.clearAllMocks();
});

async function parse(
  overrides: Record<string, unknown>,
): Promise<V3StatusData> {
  mockInvoke.mockResolvedValueOnce(v3Status(overrides));
  return statusApi.v3Status();
}

function renderView(data: V3StatusData, live = true) {
  return render(
    <V3StatusView
      categories={data.categories}
      cellContext={{
        windowStart: data.window.start,
        intervalMinutes: data.intervalMinutes,
        minRequests: data.minRequests,
        live,
      }}
      collapsed={new Set()}
      onToggle={() => undefined}
    />,
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const at = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const hm = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const slot = (start: string, end: string) => `${at(start)}–${hm(end)}`;

const S = (min: number) =>
  new Date(Date.parse(LIVE_START) + min * 60_000).toISOString();

describe("V3 cell details", () => {
  it("describes a down cell with slot, status, rate, bucket and category", async () => {
    const data = await parse({
      categories: [
        category({
          components: [
            component({
              cells: [
                cell(S(0), "down", {
                  success_rate: 0.625,
                  ttft_p50_ms: 2000,
                  top_error: "upstream_5xx",
                }),
                cell(S(5), "down", { top_error: "mystery_code" }),
                cell(S(10), "degraded", { ttft_p50_ms: 2147483647 }),
                null,
              ],
            }),
          ],
        }),
      ],
    });
    renderView(data);
    const down = screen.getByRole("button", {
      name: new RegExp(`^${slot(S(0), S(5))} · `),
    });
    const label = down.getAttribute("aria-label") ?? "";
    expect(label).toContain("服务异常");
    expect(label).toContain("成功率 62.5%");
    expect(label).toContain("首 Token 中位数 ≤ 2s");
    expect(label).toContain("上游 5xx");
    const unknownCode = screen.getByRole("button", {
      name: new RegExp(`^${slot(S(5), S(10))} · `),
    });
    expect(unknownCode.getAttribute("aria-label")).toContain("其他");
    expect(document.body.innerHTML).not.toContain("upstream_5xx");
    expect(document.body.innerHTML).not.toContain("mystery_code");

    const slow = screen.getByRole("button", {
      name: new RegExp(`^${slot(S(10), S(15))} · `),
    });
    expect(slow.getAttribute("aria-label")).toContain("> 600s");
    expect(slow.getAttribute("aria-label")).toContain(
      "首 Token 等待时间超过了设定值",
    );
    // null 格子按窗口起点推算时段，写「无请求」
    expect(
      screen.getByRole("button", {
        name: new RegExp(`^${slot(S(15), S(20))} · 无请求`),
      }),
    ).toBeInTheDocument();
  });

  it("marks the last insufficient cell as collecting only on the latest window", async () => {
    const data = await parse({
      categories: [
        category({
          components: [
            component({
              cells: [cell(S(0), "operational"), cell(S(5), "insufficient")],
            }),
          ],
        }),
      ],
    });
    const { unmount } = renderView(data, true);
    const live = screen.getByRole("button", {
      name: new RegExp(`^${slot(S(5), S(10))} · `),
    });
    expect(live.getAttribute("aria-label")).toContain(
      "这个时段的请求还在统计中",
    );
    expect(live.className).toMatch(/animate-pulse/);
    unmount();

    renderView(data, false);
    const past = screen.getByRole("button", {
      name: new RegExp(`^${slot(S(5), S(10))} · `),
    });
    expect(past.getAttribute("aria-label")).toContain(
      "这个时段请求太少（少于 3 个），不判断状态",
    );
    expect(past.className).not.toMatch(/animate-pulse/);
  });
});

describe("V3 component header", () => {
  it("shows the component status, model list and description title", async () => {
    const data = await parse({
      categories: [
        category({
          components: [
            component({
              status: "down",
              description: "组件说明",
              models: ["m1", "m2", "m3", "m4", "m5"],
            }),
          ],
        }),
      ],
    });
    renderView(data);
    expect(screen.getByText("服务异常")).toBeInTheDocument();
    expect(screen.queryByText("claude-sonnet-4-5")).toBeNull();
    expect(screen.getByText("m1, m2, m3 等 2 个模型")).toHaveAttribute(
      "title",
      "m1, m2, m3, m4, m5",
    );
    expect(screen.getByText("Claude 标准")).toHaveAttribute(
      "title",
      "Claude 标准",
    );
    fireEvent.click(screen.getByRole("button", { name: "Claude 标准" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("组件说明");
  });
});

describe("V3 legend", () => {
  it("lists four states and explains the rules with gateway thresholds", async () => {
    const data = await parse({ min_requests: 1, idle_probe: true });
    render(<V3Legend data={data} />);
    for (const text of ["正常", "性能下降", "服务异常", "无请求"]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    const help = screen.getByRole("button", { name: "状态判断规则" });
    fireEvent.click(help);
    const rules = await screen.findByRole("tooltip");
    expect(rules.textContent).toContain("失败率 ≥ 20%");
    expect(rules.textContent).toContain("超过 10 秒");
    expect(rules.textContent).toContain("少于 1 个");
    expect(rules.textContent).toContain(
      "请求太少的时段可能由系统探测补充判断。",
    );
  });
});
