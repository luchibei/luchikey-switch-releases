import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { formatDateTime } from "@/lib/luchikey/format";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import {
  BROKEN,
  GENERATED_AT,
  SIGNED_IN,
  SIGNED_OUT,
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
  status: { signedIn: true, user: { id: 42 } } as {
    signedIn: boolean;
    user: { id: number } | null;
  },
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
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => openConsole,
}));

import { PelicanPage } from "@/components/luchikey/pelican/PelicanPage";
import {
  clearPelicanIntent,
  openPelicanPage,
} from "@/components/luchikey/pelican/pelicanIntent";
import * as pelicanHtml from "@/lib/luchikey/pelicanHtml";

const onNavigate = vi.fn();

function renderPage(): QueryClient {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <PelicanPage onNavigate={onNavigate} />
    </QueryClientProvider>,
  );
  return client;
}

const sections = () =>
  screen
    .getAllByRole("heading", { level: 2 })
    .map((heading) => heading.textContent);

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  account.signedIn = true;
  account.status = { signedIn: true, user: { id: 42 } };
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  pelicanApi.list.mockReset().mockResolvedValue(showcase());
  pelicanApi.item
    .mockReset()
    .mockImplementation(async (id: number) => detail(id));
});

afterEach(() => {
  clearPelicanIntent();
  vi.clearAllMocks();
});

describe("PelicanPage states", () => {
  it("asks to sign in when signed out", async () => {
    account.signedIn = false;
    account.status = { signedIn: false, user: null };
    relayAccountApi.status.mockResolvedValue(SIGNED_OUT);
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "登录" }));
    expect(account.openLogin).toHaveBeenCalledTimes(1);
    expect(screen.getByText("登录后查看各模型的测智作品")).toBeInTheDocument();
    expect(pelicanApi.list).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "刷新" })).toBeNull();
  });

  it("shows skeleton cards while the list loads", async () => {
    pelicanApi.list.mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(screen.getByTestId("lk-pelican-skeleton")).toBeInTheDocument();
    await waitFor(() => expect(pelicanApi.list).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("lk-pelican-skeleton").children).toHaveLength(8);
  });

  it("says why the list failed and retries", async () => {
    pelicanApi.list.mockRejectedValueOnce(BROKEN);
    renderPage();
    expect(await screen.findByText(/读取测智作品失败/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(
      await screen.findByText(/测智任务限制了模型的输出长度/),
    ).toBeVisible();
    expect(pelicanApi.list).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/读取测智作品失败/)).toBeNull();
  });

  it("shows forbidden empty state without Retry button on 403 (P2-4)", async () => {
    pelicanApi.list.mockRejectedValueOnce({
      kind: "forbidden",
      status: 403,
      message: "forbidden",
    });
    renderPage();
    const box = await screen.findByTestId("lk-pelican-forbidden");
    expect(box).toHaveTextContent("暂无访问权限");
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("explains a closed showcase and offers 全部功能", async () => {
    pelicanApi.list.mockResolvedValue(showcase({ enabled: false, groups: [] }));
    renderPage();
    expect(await screen.findByText("鹈鹕测智暂未开放")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "全部功能" }));
    expect(onNavigate).toHaveBeenCalledWith("lkAll");
  });

  it("says when no group is shown", async () => {
    pelicanApi.list.mockResolvedValue(showcase({ groups: [] }));
    renderPage();
    expect(await screen.findByText("暂无作品")).toBeInTheDocument();
    expect(
      screen.getByText("管理员还没有选择要展示的分组。"),
    ).toBeInTheDocument();
  });
});

describe("PelicanPage gallery", () => {
  it("shows the notice, the rules, the groups and the card facts", async () => {
    renderPage();
    expect(
      await screen.findByText(/测智任务限制了模型的输出长度/),
    ).toBeInTheDocument();
    expect(
      screen.getByText("共 12 个作品 · 每个分组最多保留 20 个 · 保留 7 天"),
    ).toBeInTheDocument();
    expect(sections()).toEqual(["Claude 组", "GPT 组", "空组"]);
    expect(
      screen.getByText("该分组还没有作品，定时测试成功生成后会出现在这里。"),
    ).toBeInTheDocument();
    // 卡片：模型、强度和耗时、时间；不认识的强度不显示
    const time = formatDateTime(GENERATED_AT, "zh");
    const card = screen.getByRole("button", {
      name: `Claude 组 · claude-x，${time} 生成，打开作品`,
    });
    const face = card.closest("li") as HTMLElement;
    expect(within(face).getByText("高推理 · 耗时 12.3 秒")).toBeInTheDocument();
    expect(within(face).getByText(time)).toBeInTheDocument();
    const other = screen
      .getByRole("button", { name: /claude-y/ })
      .closest("li") as HTMLElement;
    expect(within(other).queryByText(/推理/)).toBeNull();
  });

  it("filters by group and shows all works of a long group", async () => {
    const user = userEvent.setup();
    renderPage();
    const filter = await screen.findByRole("group", { name: "按分组筛选" });
    const chips = within(filter).getAllByRole("button");
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "全部分组",
      "Claude 组 2",
      "GPT 组 10",
      "空组 0",
    ]);
    expect(chips[0]).toHaveAttribute("aria-pressed", "true");

    // 全部分组下 GPT 组只显示 8 张，组尾「查看全部 10 个」
    const gpt = screen.getByRole("region", { name: "GPT 组" });
    expect(within(gpt).getAllByTestId("lk-pelican-card")).toHaveLength(8);
    await user.click(
      within(gpt).getByRole("button", { name: "查看全部 10 个" }),
    );
    expect(sections()).toEqual(["GPT 组"]);
    expect(screen.getAllByTestId("lk-pelican-card")).toHaveLength(10);
    const gptChip = within(filter).getByRole("button", { name: "GPT 组 10" });
    expect(gptChip).toHaveAttribute("aria-pressed", "true");
    // 「查看全部」按钮没了：焦点放到选中的胶囊上
    await waitFor(() => expect(gptChip).toHaveFocus());

    await user.click(
      within(filter).getByRole("button", { name: "Claude 组 2" }),
    );
    expect(sections()).toEqual(["Claude 组"]);
    await user.click(within(filter).getByRole("button", { name: "全部分组" }));
    expect(sections()).toEqual(["Claude 组", "GPT 组", "空组"]);
  });

  it("has no filter with a single group", async () => {
    pelicanApi.list.mockResolvedValue(
      showcase({ groups: [group(3, "唯一分组", [item(31, 3)])] }),
    );
    renderPage();
    expect(await screen.findByText("唯一分组")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "按分组筛选" })).toBeNull();
  });

  it("falls back to all groups when the chosen group disappears", async () => {
    const user = userEvent.setup();
    const client = renderPage();
    const filter = await screen.findByRole("group", { name: "按分组筛选" });
    await user.click(
      within(filter).getByRole("button", { name: "Claude 组 2" }),
    );
    expect(sections()).toEqual(["Claude 组"]);

    const [, gpt, empty] = showcase().groups;
    pelicanApi.list.mockResolvedValue(showcase({ groups: [gpt, empty] }));
    await act(() =>
      client.invalidateQueries({
        queryKey: ["luchikey-relay", "pelican-list"],
      }),
    );
    await waitFor(() => expect(sections()).toEqual(["GPT 组", "空组"]));
    expect(screen.getByRole("button", { name: "全部分组" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("opens on the group another page asked for", async () => {
    // 测试里没有 App：跳页不成，但请求记下了
    expect(openPelicanPage(4)).toBe(false);
    renderPage();
    await waitFor(() => expect(sections()).toEqual(["GPT 组"]));
  });

  it("refreshes only the list, keeping the loaded works", async () => {
    renderPage();
    await screen.findByText("Claude 组");
    await waitFor(() => expect(pelicanApi.item).toHaveBeenCalledTimes(10));
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(pelicanApi.list).toHaveBeenCalledTimes(2));
    expect(pelicanApi.item).toHaveBeenCalledTimes(10);
  });

  it("retries one failed work only", async () => {
    pelicanApi.item.mockImplementation(async (id: number) => {
      if (id === 31) throw BROKEN;
      return detail(id);
    });
    renderPage();
    const reload = await screen.findByRole("button", {
      name: "重新加载这张作品",
    });
    expect(screen.getByText("加载失败")).toBeInTheDocument();
    // 卡片覆盖按钮的 title 透出真实错误原因（不再被模型名遮挡）
    const failedCardButton = screen.getByRole("button", { name: /claude-x/ });
    expect(failedCardButton).toHaveAttribute(
      "title",
      "LuchiKey 返回了无法识别的内容，请更新到最新版本",
    );
    const calls = () =>
      pelicanApi.item.mock.calls.filter(([id]) => id === 31).length;
    expect(calls()).toBe(1);
    pelicanApi.item.mockImplementation(async (id: number) => detail(id));
    await userEvent.click(reload);
    await waitFor(() => expect(calls()).toBe(2));
    await waitFor(() => expect(screen.queryByText("加载失败")).toBeNull());
    // 其他作品不重拉
    expect(pelicanApi.item.mock.calls.filter(([id]) => id === 32)).toHaveLength(
      1,
    );
  });

  it("header Refresh retries errored item queries while keeping succeeded works cached", async () => {
    pelicanApi.list.mockResolvedValue(
      showcase({
        groups: [group(3, "Claude 组", [item(31, 3), item(32, 3)])],
      }),
    );
    pelicanApi.item.mockImplementation(async (id: number) => {
      if (id === 31) throw BROKEN;
      return detail(id);
    });
    renderPage();
    expect(await screen.findByText("加载失败")).toBeInTheDocument();
    expect(pelicanApi.item.mock.calls.filter(([id]) => id === 31)).toHaveLength(
      1,
    );
    expect(pelicanApi.item.mock.calls.filter(([id]) => id === 32)).toHaveLength(
      1,
    );

    // 后端恢复后点击页头「刷新」：只重试失败的 31，不重拉已成功的 32
    pelicanApi.item.mockImplementation(async (id: number) => detail(id));
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(screen.queryByText("加载失败")).toBeNull());
    expect(pelicanApi.item.mock.calls.filter(([id]) => id === 31)).toHaveLength(
      2,
    );
    expect(pelicanApi.item.mock.calls.filter(([id]) => id === 32)).toHaveLength(
      1,
    );
  });

  it("skips DOMParser artwork preparation if query is cancelled before IPC resolves", async () => {
    const prepareSpy = vi.spyOn(pelicanHtml, "preparePelicanArtworkAsync");
    let resolveItem: (value: ReturnType<typeof detail>) => void = () => {};
    pelicanApi.list.mockResolvedValue(
      showcase({ groups: [group(3, "Claude 组", [item(31, 3)])] }),
    );
    pelicanApi.item.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveItem = resolve;
        }),
    );
    const client = renderPage();
    await waitFor(() => expect(pelicanApi.item).toHaveBeenCalledWith(31));

    await client.cancelQueries({
      queryKey: ["luchikey-relay", "pelican-item", 31],
    });
    resolveItem(detail(31));
    await new Promise((done) => setTimeout(done, 20));
    expect(prepareSpy).not.toHaveBeenCalled();
    prepareSpy.mockRestore();
  });
});

describe("PelicanPage sandbox", () => {
  it("renders works only in script-less sandboxed frames", async () => {
    renderPage();
    await waitFor(() =>
      expect(document.querySelectorAll("iframe")).toHaveLength(10),
    );
    for (const frame of Array.from(document.querySelectorAll("iframe"))) {
      expect(frame.getAttribute("sandbox")).toBe("");
      expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
      expect(frame.getAttribute("tabindex")).toBe("-1");
      expect(frame.style.pointerEvents).toBe("none");
      const srcdoc = frame.getAttribute("srcdoc") ?? "";
      expect(srcdoc).toContain("Content-Security-Policy");
      expect(srcdoc).toContain("script-src 'none'");
      expect(srcdoc).not.toMatch(/<script/i);
    }
    // 作品的节点从不进应用自己的文档（不用 innerHTML）
    expect(document.getElementById("pelican-body")).toBeNull();
    expect(document.querySelector("circle")).toBeNull();
  });

  it("does not draw thumbnails of very large works", async () => {
    const big = `<svg width='40' height='30'><desc>${"x".repeat(600 * 1024)}</desc></svg>`;
    pelicanApi.list.mockResolvedValue(
      showcase({ groups: [group(3, "大作品", [item(31, 3)])] }),
    );
    pelicanApi.item.mockResolvedValue(detail(31, big));
    renderPage();
    expect(await screen.findByText("作品较大，点开查看")).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("explains outputs it cannot show", async () => {
    pelicanApi.list.mockResolvedValue(
      showcase({ groups: [group(3, "无作品", [item(31, 3)])] }),
    );
    pelicanApi.item.mockResolvedValue(detail(31, "Sorry, I can't draw."));
    renderPage();
    expect(
      await screen.findByText("这次输出里没有可展示的作品"),
    ).toBeInTheDocument();
  });
});

describe("PelicanPage thumbnails off screen", () => {
  /** 只模拟作品卡的观察者：记下每张卡的回调 */
  let cards: IntersectionObserverCallback[] = [];

  beforeEach(() => {
    cards = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        callback: IntersectionObserverCallback;
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback;
        }
        observe(target: Element) {
          if (target.closest("[data-testid='lk-pelican-card']")) {
            cards.push(this.callback);
          }
        }
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function scroll(isIntersecting: boolean) {
    act(() => {
      cards.forEach((callback) =>
        callback(
          [{ isIntersecting } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        ),
      );
    });
  }

  it("drops the frame when a card leaves the viewport and reuses the cache", async () => {
    pelicanApi.list.mockResolvedValue(
      showcase({ groups: [group(3, "Claude 组", [item(31, 3)])] }),
    );
    renderPage();
    await waitFor(() => expect(cards.length).toBeGreaterThan(0));
    expect(document.querySelector("iframe")).toBeNull();

    scroll(true);
    await waitFor(() =>
      expect(document.querySelector("iframe")).not.toBeNull(),
    );

    // 滚远了：框卸掉（动画不再跑），不重拉
    scroll(false);
    expect(document.querySelector("iframe")).toBeNull();
    scroll(true);
    expect(document.querySelector("iframe")).not.toBeNull();
    expect(pelicanApi.item).toHaveBeenCalledTimes(1);
  });
});
