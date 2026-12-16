import { screen, within } from "@testing-library/react";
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

import {
  category,
  component,
  createV3Gateway,
  renderV3Page,
  v3Status,
} from "./v3Gateway";

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function setup(overrides: Record<string, unknown>) {
  mockInvoke.mockImplementation(
    createV3Gateway({ status: () => v3Status(overrides) }),
  );
  return renderV3Page();
}

const featured = (overrides: Record<string, unknown> = {}) =>
  component({
    id: 99,
    name: "核心主链路",
    description: "主链路说明",
    ...overrides,
  });

/** 置顶卡片（带「近 N 天可用率」的那块） */
async function featuredCard() {
  const heading = await screen.findByRole("heading", { name: "核心主链路" });
  return heading.closest("section") as HTMLElement;
}

describe("V3 featured card", () => {
  it("renders the featured component both on the card and in its category", async () => {
    setup({
      featured: featured({ id: 10, name: "核心主链路" }),
      categories: [
        category({ components: [component({ id: 10, name: "核心主链路" })] }),
      ],
    });
    await featuredCard();
    expect(screen.getAllByText("核心主链路")).toHaveLength(2);
  });

  it.each([
    ["operational", "正常运行"],
    ["degraded", "性能下降"],
    ["down", "服务异常"],
    ["unknown", "暂无近期请求数据"],
  ])("shows the headline for %s", async (status, headline) => {
    setup({ featured: featured({ status }), categories: [] });
    const card = await featuredCard();
    expect(within(card).getByText(headline)).toBeInTheDocument();
  });

  it("formats availability and names its range", async () => {
    setup({
      featured: featured({ availability: 99.996 }),
      categories: [
        category({
          availability: null,
          components: [
            component({ id: 1, name: "A", availability: 97.4612 }),
            component({ id: 2, name: "B", availability: null }),
          ],
        }),
      ],
    });
    const card = await featuredCard();
    expect(within(card).getByText("99.99%")).toBeInTheDocument();
    expect(within(card).getByText("近 7 天可用率")).toBeInTheDocument();
    expect(screen.getByText("可用率 97.46%")).toBeInTheDocument();
    // 组件 B 和分类标题都是 null
    expect(screen.getAllByText("可用率 —")).toHaveLength(2);
  });

  it.each([
    [-480, "（北京时间）"],
    [420, "（UTC-7）"],
    [-330, "（UTC+5:30）"],
  ])("names the zone for offset %s", async (offset, zone) => {
    vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(offset);
    setup({ featured: featured(), categories: [] });
    const card = await featuredCard();
    expect(
      // 「+」在正则里是量词：按纯文本比对开头和结尾
      within(card).getByText(
        (text) => text.startsWith("统计自 ") && text.endsWith(zone),
      ),
    ).toBeInTheDocument();
  });

  it("says no statistics without data_through, also in the overview strip", async () => {
    setup({ featured: featured(), categories: [], data_through: null });
    const card = await featuredCard();
    expect(within(card).getByText("暂无统计数据")).toBeInTheDocument();
    expect(screen.getAllByText("暂无统计数据")).toHaveLength(2);
  });

  it("uses the default footer, or the admin note as plain text", async () => {
    const { unmount } = setup({ featured: featured(), categories: [] });
    expect(
      await screen.findByText(/状态根据本站用户的真实请求统计/),
    ).toBeInTheDocument();
    unmount();

    setup({
      featured: featured(),
      categories: [],
      footer_note: "第一行 <b>不解析</b>\n第二行",
    });
    const note = await screen.findByText(/第一行 <b>不解析<\/b>/);
    expect(note.textContent).toBe("第一行 <b>不解析</b>\n第二行");
    expect(note.querySelector("b")).toBeNull();
  });

  it("shows the empty state without paging when nothing is configured", async () => {
    setup({ featured: null, categories: [] });
    expect(
      await screen.findByText("管理员还没有配置要展示的组件。"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "更早的时段" })).toBeNull();
    expect(screen.queryByText("系统状态")).toBeNull();
  });
});
