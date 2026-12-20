import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { formatDateTime } from "@/lib/luchikey/format";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import {
  BROKEN,
  GENERATED_AT,
  NOT_FOUND,
  SCRIPTED_HTML,
  SIGNED_IN,
  detail,
  group,
  item,
  showcase,
} from "./pelicanFixtures";

const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const pelicanApi = vi.hoisted(() => ({ list: vi.fn(), item: vi.fn() }));
const account = vi.hoisted(() => ({
  signedIn: true,
  loading: false,
  status: { signedIn: true, user: { id: 42 } },
  openLogin: vi.fn(),
  reportError: vi.fn(),
}));
const openConsole = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayPelican", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPelican")>()),
  pelicanApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => openConsole,
}));

import { PelicanFrame } from "@/components/luchikey/pelican/PelicanFrame";
import { PelicanPage } from "@/components/luchikey/pelican/PelicanPage";

const TIME = formatDateTime(GENERATED_AT, "zh");

function renderPage() {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <PelicanPage onNavigate={vi.fn()} />
    </QueryClientProvider>,
  );
}

/** 只有一组两张：Claude 组的 claude-x（31）和 claude-y（32） */
function oneGroup() {
  return showcase({ groups: [showcase().groups[0]] });
}

async function openCard(model: RegExp) {
  const card = await screen.findByRole("button", { name: model });
  await userEvent.click(card);
  return screen.findByTestId("lk-pelican-preview");
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  pelicanApi.list.mockReset().mockResolvedValue(oneGroup());
  pelicanApi.item
    .mockReset()
    .mockImplementation(async (id: number) => detail(id));
});

afterEach(() => vi.clearAllMocks());

describe("PelicanPreviewDialog", () => {
  it("opens from a card with the title, facts and sizing switch", async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openCard(/claude-x/);
    expect(
      within(dialog).getByRole("heading", { name: "Claude 组 · claude-x" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(`高推理 · 耗时 12.3 秒 · ${TIME} 生成`),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "作品在隔离框里显示：不运行脚本、不能联网，也读取不到你的账号信息。",
      ),
    ).toBeInTheDocument();
    // 静态作品：没有脚本说明
    expect(within(dialog).queryByText(/动画靠脚本运行/)).toBeNull();

    const sizing = within(dialog).getByRole("group", { name: "预览缩放" });
    const fit = within(sizing).getByRole("button", { name: "适应窗口" });
    const actual = within(sizing).getByRole("button", { name: "实际大小" });
    expect(fit).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).queryByRole("region")).toBeNull();
    await user.click(actual);
    expect(actual).toHaveAttribute("aria-pressed", "true");
    const stage = within(dialog).getByRole("region", {
      name: "作品画面，可以滚动",
    });
    expect(stage).toHaveClass("overflow-auto");
    await user.click(fit);
    expect(fit).toHaveAttribute("aria-pressed", "true");

    const frame = await waitFor(() => {
      const found = dialog.querySelector("iframe");
      expect(found).not.toBeNull();
      return found as HTMLIFrameElement;
    });
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("title")).toBe("Claude 组 · claude-x 的作品");
    // 对话框里的框不藏起来；卡片上的缩略图是装饰
    expect(frame.getAttribute("aria-hidden")).toBeNull();
  });

  it("closes with Escape and with 关闭", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCard(/claude-x/);
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("lk-pelican-preview")).toBeNull(),
    );
    const dialog = await openCard(/claude-y/);
    await user.click(within(dialog).getByRole("button", { name: "关闭" }));
    await waitFor(() =>
      expect(screen.queryByTestId("lk-pelican-preview")).toBeNull(),
    );
  });

  it("offers the console window for script-driven works", async () => {
    pelicanApi.item.mockImplementation(async (id: number) =>
      detail(id, id === 31 ? SCRIPTED_HTML : undefined),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await openCard(/claude-x/);
    expect(
      await within(dialog).findByText(
        "这张作品的动画靠脚本运行，应用里只显示静态画面。",
      ),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "在控制台窗口中播放" }),
    );
    expect(openConsole).toHaveBeenCalledWith("pelicanShowcase");
    // 框里没有脚本
    const srcdoc = dialog.querySelector("iframe")?.getAttribute("srcdoc") ?? "";
    expect(srcdoc).not.toMatch(/<script/i);
    expect(srcdoc).toContain("<canvas");
  });

  it("says when a work expired and refreshes the list once", async () => {
    pelicanApi.list.mockResolvedValue(
      showcase({
        groups: [
          group(3, "Claude 组", [item(31, 3), item(32, 3), item(33, 3)]),
        ],
      }),
    );
    pelicanApi.item.mockRejectedValue(NOT_FOUND);
    renderPage();
    await waitFor(() =>
      expect(screen.getAllByText("作品已过期或被移除")).toHaveLength(3),
    );
    await waitFor(() => expect(pelicanApi.list).toHaveBeenCalledTimes(2));
    // 404 不自动重试：每张卡只拉了一次
    expect(pelicanApi.item).toHaveBeenCalledTimes(3);
    const dialog = await openCard(/model-31/);
    expect(
      await within(dialog).findByText("作品已过期或被移除"),
    ).toBeInTheDocument();
    // 每次进页面最多刷新一次列表
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pelicanApi.list).toHaveBeenCalledTimes(2);
  });

  it("retries only the failed work from the dialog", async () => {
    pelicanApi.item.mockImplementation(async (id: number) => {
      if (id === 31) throw BROKEN;
      return detail(id);
    });
    const user = userEvent.setup();
    renderPage();
    const calls = (id: number) =>
      pelicanApi.item.mock.calls.filter(([called]) => called === id).length;
    // 卡片上先失败一次
    expect(
      await screen.findByRole("button", { name: "重新加载这张作品" }),
    ).toBeInTheDocument();
    // 打开对话框时会再试一次（查询有新的观察者），仍然失败：说原因，给重试
    const dialog = await openCard(/claude-x/);
    const reload = await within(dialog).findByRole("button", {
      name: "重新加载这张作品",
    });
    await waitFor(() => expect(calls(31)).toBe(2));
    expect(within(dialog).getByText(/加载失败/)).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "LuchiKey 返回了无法识别的内容，请更新到最新版本",
      ),
    ).toBeInTheDocument();
    pelicanApi.item.mockImplementation(async (id: number) => detail(id));
    await user.click(reload);
    await waitFor(() => expect(dialog.querySelector("iframe")).not.toBeNull());
    expect(calls(31)).toBe(3);
    // 别的作品不重拉
    expect(calls(32)).toBe(1);
  });

  it("measures untransformed clientWidth/clientHeight in PelicanFrame instead of CSS-scaled rect", () => {
    const clientWidthSpy = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(800);
    const clientHeightSpy = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(600);
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        width: 760,
        height: 570,
        top: 0,
        left: 0,
        bottom: 570,
        right: 760,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
    try {
      render(
        <PelicanFrame
          doc="<!doctype html><svg width='800' height='600'></svg>"
          viewport={{ width: 800, height: 600 }}
          title="scaled-check"
          mode="fit"
        />,
      );
      const iframe = screen.getByTitle("scaled-check");
      // 若误用 getBoundingClientRect() 的 760x570 会缩成 scale(0.95)；用 clientWidth/Height 应为 scale(1)
      expect(iframe.style.transform).toBe("scale(1)");
    } finally {
      clientWidthSpy.mockRestore();
      clientHeightSpy.mockRestore();
      rectSpy.mockRestore();
    }
  });
});
