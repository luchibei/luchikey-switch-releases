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

import {
  category,
  component,
  createV3Gateway,
  renderV3Page,
  v3Status,
  win,
} from "./v3Gateway";

afterEach(() => {
  vi.clearAllMocks();
});

const CATEGORIES = [
  category({
    id: 1,
    name: "Claude",
    description: "Anthropic 系列",
    components: [
      component({ id: 10, name: "Claude 标准", models: ["claude-sonnet-4-5"] }),
      component({ id: 11, name: "Claude Max", models: ["claude-opus-4-1"] }),
      component({ id: 12, name: "Claude 备用", models: ["claude-haiku-4-5"] }),
    ],
  }),
  category({
    id: 2,
    name: "OpenAI",
    components: [
      component({ id: 20, name: "Codex", models: ["gpt-5.2-codex"] }),
    ],
  }),
];

function setup() {
  mockInvoke.mockImplementation(
    createV3Gateway({
      status: (q) =>
        q.end
          ? v3Status({
              window: win("2026-11-26T00:30:00Z", "2026-11-26T01:00:00Z"),
              categories: CATEGORIES,
            })
          : v3Status({ categories: CATEGORIES }),
    }),
  );
  return renderV3Page();
}

const search = () => screen.getByRole("searchbox", { name: "搜索组件" });

describe("V3 search and collapse", () => {
  it("filters by model, keeps whole categories, ignores case and spaces", async () => {
    setup();
    await screen.findByText("Codex");
    fireEvent.change(search(), { target: { value: "  OPUS " } });
    expect(screen.getByText("Claude Max")).toBeInTheDocument();
    expect(screen.queryByText("Claude 标准")).toBeNull();
    expect(screen.queryByText("Codex")).toBeNull();
    expect(
      screen.getByRole("button", { name: /1 个组件/ }),
    ).toBeInTheDocument();

    fireEvent.change(search(), { target: { value: "openai" } });
    expect(screen.getByText("Codex")).toBeInTheDocument();
    expect(screen.queryByText("Claude Max")).toBeNull();
  });

  it("shows no-match with a clear action, and Esc clears", async () => {
    setup();
    await screen.findByText("Codex");
    fireEvent.change(search(), { target: { value: "xyz" } });
    expect(screen.getByText("没有匹配「xyz」的组件")).toBeInTheDocument();
    // 搜索框里的 × 也叫「清除搜索」：这里点无结果行里的那个
    const noMatchRow = screen.getByText("没有匹配「xyz」的组件").parentElement!;
    fireEvent.click(
      within(noMatchRow).getByRole("button", { name: "清除搜索" }),
    );
    expect(screen.getByText("Codex")).toBeInTheDocument();

    fireEvent.change(search(), { target: { value: "codex" } });
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(search()).toHaveValue("");
    expect(screen.getByText("Claude 标准")).toBeInTheDocument();
  });

  it("auto-expands collapsed categories while searching and restores collapse when cleared (P0-33)", async () => {
    setup();
    await screen.findByText("Codex");
    const toggle = screen.getByRole("button", { name: /3 个组件/ });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Claude 标准")).toBeNull();

    // 翻页时未搜索仍保留折叠状态
    const older = screen.getByRole("button", { name: "更早的时段" });
    fireEvent.click(older);
    await screen.findByText("正在查看历史时段，不会自动刷新");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /3 个组件/ })).toHaveAttribute(
        "aria-expanded",
        "false",
      ),
    );

    // 搜索命中折叠分类下的组件时自动展开展示，不隐藏命中结果
    fireEvent.change(search(), { target: { value: "opus" } });
    expect(screen.getByText("Claude Max")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /1 个组件/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.queryByText("Codex")).toBeNull();

    // 清空搜索后恢复用户之前的折叠状态
    fireEvent.change(search(), { target: { value: "" } });
    expect(screen.getByRole("button", { name: /3 个组件/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByText("Claude 标准")).toBeNull();
  });

  it("explains a category with its description", async () => {
    setup();
    await screen.findByText("Codex");
    expect(
      screen.getByRole("button", { name: "Claude" }),
    ).toHaveAccessibleDescription("Anthropic 系列");
  });
});
