import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
  useOptionalRelayAccount: () => ({
    signedIn: true,
    status: {
      signedIn: true,
      host: "sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
    },
  }),
}));

afterEach(() => {
  vi.clearAllMocks();
});

import {
  coverage,
  createGateway,
  metric,
  queriesTo,
  renderStatusPage,
  snapshot,
} from "./v2Gateway";

async function openErrors(
  items: unknown[],
  snap:
    | Record<string, unknown>
    | ((query: Record<string, string>) => unknown) = snapshot(),
) {
  mockInvoke.mockImplementation(
    createGateway({
      overrides: {
        "monitor.v2Errors": () => ({ coverage: coverage(300), items }),
        "monitor.v2Snapshot": typeof snap === "function" ? snap : () => snap,
      },
    }),
  );
  renderStatusPage();
  await screen.findByText("实时分组");
  await screen.findByRole("region", { name: "近 90 分钟整体指标" });
  fireEvent.click(screen.getByRole("tab", { name: "错误分布" }));
}

describe("V2 error mix", () => {
  it("shows unknown categories verbatim instead of folding them into 其他", async () => {
    await openErrors([
      { category: "timeout", count: 0, rate: 0.25, ignored: false },
      { category: "weird_new", count: 0, rate: 0.0035, ignored: false },
      { category: "other", count: 0, rate: 0.1, ignored: false },
    ]);
    expect(await screen.findByText("weird_new")).toBeInTheDocument();
    expect(screen.getAllByText("其他")).toHaveLength(1);
    expect(screen.getByText("0.35%")).toBeInTheDocument();
    expect(screen.getByText("25.0%")).toBeInTheDocument();
    expect(
      screen.getByText("仅展示各类错误的占比，具体错误消息仅管理员可见"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("标记为「已忽略」的类别不计入错误率和健康分"),
    ).toBeNull();
  });

  it("explains ignored categories when one is present without dropping contrast via opacity-60 (HV-P0-4)", async () => {
    await openErrors([
      { category: "client_cancelled", count: 0, rate: 0.1, ignored: true },
    ]);
    expect(
      await screen.findByText("标记为「已忽略」的类别不计入错误率和健康分"),
    ).toBeInTheDocument();
    expect(screen.getByText("已忽略")).toBeInTheDocument();
    const labelEl = screen.getByText("客户端取消");
    expect(labelEl.className).toContain("line-through");
    expect(labelEl.closest("li")?.className).not.toContain("opacity-60");
  });

  it("says there were no failed requests when the range has samples", async () => {
    await openErrors([]);
    expect(
      await screen.findByText("近 90 分钟没有出错的请求"),
    ).toBeInTheDocument();
  });

  /** 只看 Anthropic，等错误分布和汇总都按这个筛选取过 */
  async function filterAnthropic() {
    const trigger = await screen.findByRole("button", { name: /^平台：全部$/ });
    await waitFor(() => expect(trigger).not.toBeDisabled());
    fireEvent.click(trigger);
    const popover = await screen.findByRole("dialog");
    fireEvent.click(
      within(popover).getByRole("checkbox", { name: "Anthropic" }),
    );
    const filtered = { range: "90m", platform: "anthropic" };
    await waitFor(() => {
      expect(queriesTo(mockInvoke, "monitor.v2Errors")).toContainEqual(
        filtered,
      );
      expect(queriesTo(mockInvoke, "monitor.v2Snapshot")).toContainEqual(
        filtered,
      );
    });
  }

  it("still says there were no failed requests when a filter is set and the filtered range has samples", async () => {
    await openErrors([]);
    await filterAnthropic();
    await waitFor(() => {
      expect(screen.getByText("近 90 分钟没有出错的请求")).toBeInTheDocument();
      expect(screen.queryByText("当前筛选下没有可展示的数据")).toBeNull();
    });
  });

  it("offers to reset the filters when the filtered range has no samples", async () => {
    await openErrors([], (query) =>
      query.platform
        ? snapshot({ metrics: metric({ has_samples: false }) })
        : snapshot(),
    );
    await filterAnthropic();
    expect(
      await screen.findByText("当前筛选下没有可展示的数据"),
    ).toBeInTheDocument();
    expect(screen.queryByText("近 90 分钟没有出错的请求")).toBeNull();
  });

  it("keeps the not-enough-samples text when the range has no samples", async () => {
    await openErrors([], snapshot({ metrics: metric({ has_samples: false }) }));
    // 指标格的小字也是这句，这里找错误分布那一段（<p>）
    await waitFor(() =>
      expect(
        screen
          .getAllByText("近 90 分钟暂无足够请求样本")
          .some((el) => el.tagName === "P"),
      ).toBe(true),
    );
    expect(screen.queryByText("近 90 分钟没有出错的请求")).toBeNull();
  });
});
