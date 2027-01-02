import { createRef, type ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import i18n from "i18next";
import { server } from "../../../msw/server";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  AppPageHeader,
  WindowChromeProvider,
} from "@/components/shell/AppPageHeader";
import type { SettingsSection, View } from "@/lib/navigation";
import type { VisibleApps } from "@/types";
import type { LuchiKeyShellProps } from "@/components/luchikey/shell/LuchiKeyShell";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const account = vi.hoisted(() => ({
  signedIn: false,
  loading: false,
  loginOpen: false,
  status: undefined as
    | { user: { id?: number; email: string } | null }
    | undefined,
  openLogin: vi.fn(),
  signOut: vi.fn(),
  watchRecharge: vi.fn(),
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => () => {},
  useRelayTransientState: () => ({
    loginOpen: account.loginOpen,
    loginNotice: null,
    gatewayError: null,
  }),
}));
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/account/queries")
  >()),
  useRelaySignedIn: () => account.signedIn,
  usePublicSettings: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
  }),
  useRelayDashboard: () => ({ data: undefined, isError: false }),
  useRelayKeys: () => ({ data: undefined }),
  // 快捷入口上的「签到」要看今天签了没有：这里不去网关
  useCheckinStatus: () => ({
    data: undefined,
    isError: false,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/components/luchikey/account/statusQueries", () => ({
  useChannelStatusOverview: () => ({
    monitorEnabled: false,
    data: undefined,
    isLoading: false,
    isError: false,
  }),
}));
vi.mock("@/components/luchikey/account/subscriptionQueries", () => ({
  useSubscriptions: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
  }),
}));
vi.mock("@/hooks/useSidebarStatus", () => ({
  useSidebarStatus: () => ({
    appStatus: () => ({ mode: "direct", alert: false }),
    todayCost: 0,
    todayTokens: 0,
    todayRequests: 0,
    todayHitRate: 0,
    authNeedsAttention: false,
  }),
}));
const contactOpen = vi.hoisted(() => vi.fn());
vi.mock("@/components/luchikey/support/contact/ContactCenter", () => ({
  useContactSupport: () => ({ open: contactOpen, hasChannels: true }),
}));
const updateMock = vi.hoisted(() => ({
  hasUpdate: false,
  isDismissed: false,
  updateInfo: null as { availableVersion: string } | null,
}));
vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => updateMock,
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => vi.fn(),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));

import { LuchiKeyShell } from "@/components/luchikey/shell/LuchiKeyShell";
import { LoginOverlay } from "@/components/luchikey/account/LoginOverlay";
import {
  clearDesktopGuideIntent,
  openDesktopGuide,
} from "@/components/luchikey/guide";

const RELAY_TOOLS = {
  claude: true,
  codex: true,
  gemini: true,
} as VisibleApps;

function renderShell({
  view = "lkHome",
  settingsSection = "general",
  controls = null,
  page = <p>page-body</p>,
  withLogin = false,
}: {
  view?: View;
  settingsSection?: SettingsSection;
  controls?: ReactNode;
  page?: ReactNode;
  withLogin?: boolean;
} = {}) {
  const handlers = {
    onSelectApp: vi.fn(),
    onSelectPage: vi.fn(),
    onSelectSettingsSection: vi.fn(),
    onExitSettings: vi.fn(),
  };
  const mainRef = createRef<HTMLElement>();
  const client = createTestQueryClient();
  // 设置已经读到（「接入工具」按它排），不去请求
  client.setQueryDefaults(["settings"], { staleTime: Infinity });
  client.setQueryData(["settings"], {});
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <WindowChromeProvider controls={controls} placement="strip">
        <LuchiKeyShell
          view={view}
          activeApp="claude"
          visibleApps={RELAY_TOOLS}
          settingsSection={settingsSection}
          mainRef={mainRef}
          {...handlers}
        >
          {page}
        </LuchiKeyShell>
        {withLogin && <LoginOverlay />}
      </WindowChromeProvider>
    </QueryClientProvider>,
  );
  return { ...handlers, mainRef, unmount };
}

const SECTION_NAMES = [
  "settings.sections.general",
  "settings.sections.appConfig",
  "settings.sections.routing",
  "settings.sections.network",
  "settings.sections.data",
  "settings.sections.about",
];

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  clearDesktopGuideIntent();
  account.signedIn = false;
  account.loading = false;
  account.loginOpen = false;
  account.status = undefined;
  updateMock.hasUpdate = false;
  updateMock.isDismissed = false;
  updateMock.updateInfo = null;
});

describe("LuchiKeyShell", () => {
  it("flags the document and puts the page on the white sheet", () => {
    const { mainRef, unmount } = renderShell();
    expect(document.documentElement.dataset.lkShell).toBe("on");
    expect(document.querySelector("[data-lk-shell-root]")).toHaveClass(
      "lk-window",
    );

    const main = document.getElementById("content-area");
    expect(main?.tagName).toBe("MAIN");
    expect(main).toHaveClass("lk-sheet");
    expect(main).toHaveTextContent("page-body");
    expect(mainRef.current).toBe(main);
    // 跳转链接指向每页都有的白纸，白纸能接住焦点
    expect(
      screen.getByRole("link", { name: "nav.skipToContent" }),
    ).toHaveAttribute("href", "#content-area");
    expect(main).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("button", { name: "首页" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    unmount();
    expect(document.documentElement.dataset.lkShell).toBeUndefined();
  });

  it("opens settings from the title strip", async () => {
    const user = userEvent.setup();
    const { onSelectPage } = renderShell();
    await user.click(screen.getByRole("button", { name: "nav.settings" }));
    expect(onSelectPage).toHaveBeenLastCalledWith("settings");
  });

  it("swaps the wallet for the settings directory while in settings", async () => {
    const user = userEvent.setup();
    const { onExitSettings, onSelectSettingsSection } = renderShell({
      view: "settings",
      settingsSection: "network",
    });
    expect(screen.queryByRole("button", { name: "首页" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "nav.settings" }),
    ).toHaveAttribute("aria-current", "page");

    const sections = screen.getByRole("group", { name: "nav.settings" });
    expect(
      within(sections)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(SECTION_NAMES);
    expect(
      within(sections).getByRole("button", {
        name: "settings.sections.network",
      }),
    ).toHaveAttribute("aria-current", "page");

    await user.click(
      within(sections).getByRole("button", {
        name: "settings.sections.routing",
      }),
    );
    expect(onSelectSettingsSection).toHaveBeenLastCalledWith("routing");

    await user.click(screen.getByRole("button", { name: "nav.back" }));
    expect(onExitSettings).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("LuchiKey v1.0.0")).toBeInTheDocument();
  });

  it("folds the wallet column into an icon rail while the window is narrow", async () => {
    const user = userEvent.setup();
    const original = window.matchMedia;
    let narrow = false;
    const listeners = new Set<() => void>();
    window.matchMedia = ((query: string) => ({
      get matches() {
        return query === "(max-width: 979px)" && narrow;
      },
      media: query,
      onchange: null,
      addEventListener: (_type: string, listener: () => void) =>
        listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) =>
        listeners.delete(listener),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    // 窗口变窄 / 变宽（拖动窗口边缘、改界面缩放）：浏览器发 change
    const resize = (next: boolean) =>
      act(() => {
        narrow = next;
        listeners.forEach((listener) => listener());
      });
    try {
      const { onExitSettings } = renderShell({
        view: "settings",
        settingsSection: "general",
      });
      expect(document.querySelector("[data-rail]")).toBeNull();
      expect(
        screen.getByRole("button", { name: "收起钱包栏" }),
      ).toBeInTheDocument();

      resize(true);
      expect(document.querySelector("[data-rail]")).not.toBeNull();
      // 窗口窄时一定收起：标题条上不给「收起 / 展开」
      expect(screen.queryByRole("button", { name: "收起钱包栏" })).toBeNull();
      expect(screen.queryByRole("button", { name: "展开钱包栏" })).toBeNull();
      // 设置目录也收成图标：圆形的「返回」，分组的名字在 aria-label 里
      const back = screen.getByRole("button", { name: "nav.back" });
      expect(back).not.toHaveTextContent("nav.back");
      expect(
        within(screen.getByRole("group", { name: "nav.settings" }))
          .getAllByRole("button")
          .map((button) => button.getAttribute("aria-label")),
      ).toEqual(SECTION_NAMES);
      await user.click(back);
      expect(onExitSettings).toHaveBeenCalledTimes(1);

      resize(false);
      expect(document.querySelector("[data-rail]")).toBeNull();
    } finally {
      window.matchMedia = original;
    }
  });

  it("collapses the wallet column from the title strip and remembers it", async () => {
    const user = userEvent.setup();
    const { unmount } = renderShell();
    expect(document.querySelector("[data-rail]")).toBeNull();

    await user.click(screen.getByRole("button", { name: "收起钱包栏" }));
    expect(document.querySelector("[data-rail]")).not.toBeNull();
    const expand = screen.getByRole("button", { name: "展开钱包栏" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    // 收成图标轨后入口都还在，名字在 aria-label 里
    expect(screen.getByRole("button", { name: "首页" })).not.toHaveTextContent(
      "首页",
    );

    // 下次打开还是收起的
    unmount();
    renderShell();
    expect(document.querySelector("[data-rail]")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "展开钱包栏" }));
    expect(document.querySelector("[data-rail]")).toBeNull();
    expect(screen.getByRole("button", { name: "首页" })).toHaveTextContent(
      "首页",
    );
  });

  it("keeps the window controls in the title strip, not in page headers", () => {
    renderShell({
      controls: <button type="button">最小化</button>,
      page: <AppPageHeader title="Skills" />,
    });
    // 只有一组：标题条里的
    const minimize = screen.getByRole("button", { name: "最小化" });
    expect(minimize.parentElement).toHaveAttribute(
      "data-window-controls",
      "strip",
    );
    const pageHeader = document.querySelector("[data-page-header]");
    expect(pageHeader).not.toBeNull();
    expect(pageHeader).not.toContainElement(minimize);
  });

  it("takes the whole shell out of the tab order behind the login screen", () => {
    account.loading = true;
    renderShell({ withLogin: true });
    expect(screen.getByTestId("luchikey-login-loading")).toBeInTheDocument();
    const root = document.querySelector<HTMLElement>("[data-lk-shell-root]");
    expect(root?.inert).toBe(true);
    // 标题条和钱包栏都在里面，不只是白纸
    expect(root).toContainElement(document.getElementById("content-area"));
    expect(root).toContainElement(
      screen.getByRole("link", { name: "nav.skipToContent" }),
    );
  });

  it("shows a recoverable gateway offline banner outside settings and wires actions", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const onOpenProxy = vi.fn();
    const onDismiss = vi.fn();
    const mainRef = createRef<HTMLElement>();
    const client = createTestQueryClient();
    client.setQueryDefaults(["settings"], { staleTime: Infinity });
    client.setQueryData(["settings"], {});
    const gatewayBanner: LuchiKeyShellProps["gatewayBanner"] = {
      error: "连接超时",
      onRetry,
      onOpenProxy,
      onDismiss,
    };

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <WindowChromeProvider controls={null} placement="strip">
          <LuchiKeyShell
            view="lkHome"
            activeApp="claude"
            visibleApps={RELAY_TOOLS}
            settingsSection="general"
            mainRef={mainRef}
            onSelectApp={vi.fn()}
            onSelectPage={vi.fn()}
            onSelectSettingsSection={vi.fn()}
            onExitSettings={vi.fn()}
            gatewayBanner={gatewayBanner}
          >
            <p>page-body</p>
          </LuchiKeyShell>
        </WindowChromeProvider>
      </QueryClientProvider>,
    );

    const banner = screen.getByTestId("lk-gateway-offline-banner");
    expect(banner).toHaveTextContent("连接超时");
    // UX-02: 离线横幅内自带一键切换镜像入口，且顶栏镜像按钮在离线态下不被隐藏
    const offlineMirrorTrigger = within(banner).getByTestId(
      "lk-offline-switch-mirror",
    );
    expect(offlineMirrorTrigger).toBeInTheDocument();
    await user.click(offlineMirrorTrigger);
    expect(
      await screen.findByTestId("lk-mirror-option-auto"),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");

    const titleMirror = screen.getByTestId("lk-title-mirror-badge");
    expect(titleMirror.className).not.toContain("hidden");

    await user.click(
      within(banner).getByRole("button", { name: "检查代理设置" }),
    );
    await user.click(within(banner).getByRole("button", { name: "重试" }));
    await user.click(within(banner).getByRole("button", { name: "联系客服" }));
    await user.click(within(banner).getByRole("button", { name: "关闭提示" }));
    expect(onOpenProxy).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(contactOpen).toHaveBeenCalledWith({
      topic: "连不上 LuchiKey",
      detail: "连接超时",
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);

    rerender(
      <QueryClientProvider client={client}>
        <WindowChromeProvider controls={null} placement="strip">
          <LuchiKeyShell
            view="settings"
            activeApp="claude"
            visibleApps={RELAY_TOOLS}
            settingsSection="network"
            mainRef={mainRef}
            onSelectApp={vi.fn()}
            onSelectPage={vi.fn()}
            onSelectSettingsSection={vi.fn()}
            onExitSettings={vi.fn()}
            gatewayBanner={gatewayBanner}
          >
            <p>settings-body</p>
          </LuchiKeyShell>
        </WindowChromeProvider>
      </QueryClientProvider>,
    );
    expect(
      screen.queryByTestId("lk-gateway-offline-banner"),
    ).not.toBeInTheDocument();
  });

  it("mounts AnnouncementTicker at the top of main when signed in outside settings and hides it in settings", async () => {
    account.signedIn = true;
    account.status = { user: { id: 42, email: "demo@example.com" } };
    server.use(
      http.post("http://tauri.local/relay_call", async ({ request }) => {
        const body = (await request.json().catch(() => ({}))) as {
          endpoint?: string;
        };
        if (body.endpoint === "announcements.list") {
          return HttpResponse.json([
            {
              id: 99,
              title: "全站线路升级",
              content: "预计 3 分钟恢复",
              notify_mode: "banner",
              show_in_header: true,
              read_at: null,
              created_at: "2026-12-21T00:00:00Z",
              updated_at: null,
              starts_at: null,
              ends_at: null,
            },
          ]);
        }
        return HttpResponse.json([]);
      }),
    );
    const mainRef = createRef<HTMLElement>();
    const client = createTestQueryClient();
    client.setQueryDefaults(["settings"], { staleTime: Infinity });
    client.setQueryData(["settings"], {});

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <WindowChromeProvider controls={null} placement="strip">
          <LuchiKeyShell
            view="lkHome"
            activeApp="claude"
            visibleApps={RELAY_TOOLS}
            settingsSection="general"
            mainRef={mainRef}
            onSelectApp={vi.fn()}
            onSelectPage={vi.fn()}
            onSelectSettingsSection={vi.fn()}
            onExitSettings={vi.fn()}
          >
            <p>page-body</p>
          </LuchiKeyShell>
        </WindowChromeProvider>
      </QueryClientProvider>,
    );

    const ticker = await screen.findByTestId("lk-announcement-ticker");
    expect(document.getElementById("content-area")).toContainElement(ticker);
    expect(document.querySelector("[data-lk-ticker-slot]")).toContainElement(
      ticker,
    );
    expect(ticker).toHaveTextContent("全站线路升级");

    rerender(
      <QueryClientProvider client={client}>
        <WindowChromeProvider controls={null} placement="strip">
          <LuchiKeyShell
            view="settings"
            activeApp="claude"
            visibleApps={RELAY_TOOLS}
            settingsSection="general"
            mainRef={mainRef}
            onSelectApp={vi.fn()}
            onSelectPage={vi.fn()}
            onSelectSettingsSection={vi.fn()}
            onExitSettings={vi.fn()}
          >
            <p>settings-body</p>
          </LuchiKeyShell>
        </WindowChromeProvider>
      </QueryClientProvider>,
    );
    expect(
      screen.queryByTestId("lk-announcement-ticker"),
    ).not.toBeInTheDocument();
  });

  it("animates wallet collapse/expand (hiding mainEl shadow on expand), page scroll reveal (140ms), and skeleton-to-data crossfade (160ms), respecting reduced motion", async () => {
    const user = userEvent.setup();
    const animatedTargets: HTMLElement[] = [];
    const animateSpy = vi.fn().mockImplementation(function (this: HTMLElement) {
      animatedTargets.push(this);
      const anim = {
        cancel: vi.fn(),
        onfinish: null as (() => void) | null,
        oncancel: null as (() => void) | null,
      };
      return anim as unknown as Animation;
    });
    const originalAnimate = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = animateSpy;

    const mainRef = createRef<HTMLElement>();
    const client = createTestQueryClient();
    client.setQueryDefaults(["settings"], { staleTime: Infinity });
    client.setQueryData(["settings"], {});

    try {
      const { rerender, unmount } = render(
        <QueryClientProvider client={client}>
          <WindowChromeProvider controls={null} placement="strip">
            <LuchiKeyShell
              view="lkHome"
              activeApp="claude"
              visibleApps={RELAY_TOOLS}
              settingsSection="general"
              mainRef={mainRef}
              onSelectApp={vi.fn()}
              onSelectPage={vi.fn()}
              onSelectSettingsSection={vi.fn()}
              onExitSettings={vi.fn()}
            >
              <header className="lk-sheet-header">home-header</header>
              <div className="lk-page-scroll">
                <p>home-body</p>
              </div>
            </LuchiKeyShell>
          </WindowChromeProvider>
        </QueryClientProvider>,
      );

      // 首屏冷启不触发页面淡入
      expect(animateSpy).not.toHaveBeenCalled();

      // 手动收起钱包栏触发 200ms 合成层盖板动画
      await user.click(screen.getByRole("button", { name: "收起钱包栏" }));
      const cover = document.querySelector("[data-lk-wallet-cover]");
      expect(cover).not.toBeNull();
      expect(mainRef.current?.style.boxShadow).toBe("");
      expect(animateSpy).toHaveBeenCalledWith(
        [
          { transform: "translate3d(0, 0, 0)" },
          { transform: "translate3d(-204px, 0, 0)" },
        ],
        { duration: 200, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      );

      // 动画结束后清理盖板
      const coverAnim = animateSpy.mock.results[0].value as {
        onfinish: (() => void) | null;
      };
      act(() => coverAnim.onfinish?.());
      expect(document.querySelector("[data-lk-wallet-cover]")).toBeNull();

      // 展开钱包栏期间临时隐藏 mainEl box-shadow 消除左缘阴影缝，结束后恢复
      animateSpy.mockClear();
      animatedTargets.length = 0;
      await user.click(screen.getByRole("button", { name: "展开钱包栏" }));
      expect(mainRef.current?.style.boxShadow).toBe("none");
      const expandAnim = animateSpy.mock.results[0].value as {
        onfinish: (() => void) | null;
      };
      act(() => expandAnim.onfinish?.());
      expect(mainRef.current?.style.boxShadow).toBe("");

      // 切换页面：淡入下沉至 .lk-page-scroll（140ms + translate3d(0,4px,0)→0），页头不参与动画
      animateSpy.mockClear();
      animatedTargets.length = 0;
      rerender(
        <QueryClientProvider client={client}>
          <WindowChromeProvider controls={null} placement="strip">
            <LuchiKeyShell
              view="lkKeys"
              activeApp="claude"
              visibleApps={RELAY_TOOLS}
              settingsSection="general"
              mainRef={mainRef}
              onSelectApp={vi.fn()}
              onSelectPage={vi.fn()}
              onSelectSettingsSection={vi.fn()}
              onExitSettings={vi.fn()}
            >
              <header className="lk-sheet-header">keys-header</header>
              <div className="lk-page-scroll">
                <div aria-hidden="true">
                  <div className="h-12 motion-safe:animate-pulse" />
                </div>
              </div>
            </LuchiKeyShell>
          </WindowChromeProvider>
        </QueryClientProvider>,
      );
      expect(animatedTargets).toHaveLength(1);
      expect(animatedTargets[0]).toHaveClass("lk-page-scroll");
      expect(animatedTargets[0]).not.toHaveAttribute("data-lk-page-stage");
      expect(animateSpy).toHaveBeenCalledWith(
        [
          { opacity: 0, transform: "translate3d(0, 4px, 0)" },
          { opacity: 1, transform: "translate3d(0, 0, 0)" },
        ],
        { duration: 140, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      );

      // 骨架切真实数据：同页内骨架卸载并换入真实内容，补 160ms opacity: 0.65→1 交融
      await act(async () => {
        await Promise.resolve();
      });
      animateSpy.mockClear();
      animatedTargets.length = 0;
      rerender(
        <QueryClientProvider client={client}>
          <WindowChromeProvider controls={null} placement="strip">
            <LuchiKeyShell
              view="lkKeys"
              activeApp="claude"
              visibleApps={RELAY_TOOLS}
              settingsSection="general"
              mainRef={mainRef}
              onSelectApp={vi.fn()}
              onSelectPage={vi.fn()}
              onSelectSettingsSection={vi.fn()}
              onExitSettings={vi.fn()}
            >
              <header className="lk-sheet-header">keys-header</header>
              <div className="lk-page-scroll">
                <section data-testid="real-keys-list">real-keys</section>
              </div>
            </LuchiKeyShell>
          </WindowChromeProvider>
        </QueryClientProvider>,
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(animateSpy).toHaveBeenCalledWith(
        [{ opacity: 0.65 }, { opacity: 1 }],
        { duration: 160, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      );
      expect(animatedTargets[0]).toBe(screen.getByTestId("real-keys-list"));

      // prefers-reduced-motion: reduce 时跳过折叠盖板、切页淡入与骨架交融动画
      const originalMatchMedia = window.matchMedia;
      window.matchMedia = ((query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })) as unknown as typeof window.matchMedia;
      try {
        animateSpy.mockClear();
        await user.click(screen.getByRole("button", { name: "收起钱包栏" }));
        rerender(
          <QueryClientProvider client={client}>
            <WindowChromeProvider controls={null} placement="strip">
              <LuchiKeyShell
                view="lkWallet"
                activeApp="claude"
                visibleApps={RELAY_TOOLS}
                settingsSection="general"
                mainRef={mainRef}
                onSelectApp={vi.fn()}
                onSelectPage={vi.fn()}
                onSelectSettingsSection={vi.fn()}
                onExitSettings={vi.fn()}
              >
                <header className="lk-sheet-header">wallet-header</header>
                <div className="lk-page-scroll">
                  <div className="motion-safe:animate-pulse" />
                </div>
              </LuchiKeyShell>
            </WindowChromeProvider>
          </QueryClientProvider>,
        );
        await act(async () => {
          await Promise.resolve();
        });
        rerender(
          <QueryClientProvider client={client}>
            <WindowChromeProvider controls={null} placement="strip">
              <LuchiKeyShell
                view="lkWallet"
                activeApp="claude"
                visibleApps={RELAY_TOOLS}
                settingsSection="general"
                mainRef={mainRef}
                onSelectApp={vi.fn()}
                onSelectPage={vi.fn()}
                onSelectSettingsSection={vi.fn()}
                onExitSettings={vi.fn()}
              >
                <header className="lk-sheet-header">wallet-header</header>
                <div className="lk-page-scroll">
                  <p>wallet-body</p>
                </div>
              </LuchiKeyShell>
            </WindowChromeProvider>
          </QueryClientProvider>,
        );
        await act(async () => {
          await Promise.resolve();
        });
        expect(animateSpy).not.toHaveBeenCalled();
        expect(document.querySelector("[data-lk-wallet-cover]")).toBeNull();
      } finally {
        window.matchMedia = originalMatchMedia;
      }
      unmount();
    } finally {
      HTMLElement.prototype.animate = originalAnimate;
    }
  });

  it("consolidates gatewayBanner, envBanner, and AnnouncementTicker into a priority single-slot with expand toggle", async () => {
    const user = userEvent.setup();
    account.signedIn = true;
    account.status = { user: { id: 77, email: "slot@example.com" } };
    server.use(
      http.post("http://tauri.local/relay_call", async ({ request }) => {
        const body = (await request.json().catch(() => ({}))) as {
          endpoint?: string;
        };
        if (body.endpoint === "announcements.list") {
          return HttpResponse.json([
            {
              id: 501,
              title: "维护公告",
              content: "今晚维护",
              notify_mode: "banner",
              show_in_header: true,
              read_at: null,
              created_at: "2026-12-29T00:00:00Z",
              updated_at: null,
              starts_at: null,
              ends_at: null,
            },
          ]);
        }
        return HttpResponse.json([]);
      }),
    );
    const mainRef = createRef<HTMLElement>();
    const client = createTestQueryClient();
    client.setQueryDefaults(["settings"], { staleTime: Infinity });
    client.setQueryData(["settings"], {});

    render(
      <QueryClientProvider client={client}>
        <WindowChromeProvider controls={null} placement="strip">
          <LuchiKeyShell
            view="lkHome"
            activeApp="claude"
            visibleApps={RELAY_TOOLS}
            settingsSection="general"
            mainRef={mainRef}
            onSelectApp={vi.fn()}
            onSelectPage={vi.fn()}
            onSelectSettingsSection={vi.fn()}
            onExitSettings={vi.fn()}
            gatewayBanner={{
              error: "网关离线",
              onRetry: vi.fn(),
              onOpenProxy: vi.fn(),
              onDismiss: vi.fn(),
            }}
            envBanner={<div data-testid="mock-env-banner">环境变量冲突</div>}
          >
            <p>page-body</p>
          </LuchiKeyShell>
        </WindowChromeProvider>
      </QueryClientProvider>,
    );

    // Highest priority (gatewayBanner) is shown; envBanner & ticker are collapsed behind the single-slot toggle
    expect(screen.getByTestId("lk-gateway-offline-banner")).toBeInTheDocument();
    expect(screen.queryByTestId("mock-env-banner")).toBeNull();
    expect(screen.queryByTestId("lk-announcement-ticker")).toBeNull();

    const moreBtn = await screen.findByTestId("lk-shell-banner-more");
    await waitFor(() => expect(moreBtn).toHaveTextContent("还有 2 条提示"));
    await user.click(moreBtn);
    expect(screen.getByTestId("mock-env-banner")).toBeInTheDocument();
    expect(screen.getByTestId("lk-announcement-ticker")).toBeInTheDocument();
    expect(moreBtn).toHaveTextContent("收起提示");

    await user.click(moreBtn);
    expect(screen.queryByTestId("mock-env-banner")).toBeNull();
    expect(screen.queryByTestId("lk-announcement-ticker")).toBeNull();
  });

  it("aligns the SettingsPane About update dot with !isDismissed", () => {
    updateMock.hasUpdate = true;
    updateMock.isDismissed = false;
    const first = renderShell({ view: "settings", settingsSection: "general" });
    const aboutBtnVisible = screen.getByRole("button", {
      name: "settings.sections.about",
    });
    expect(aboutBtnVisible).toHaveAccessibleDescription(
      "nav.settingsHasUpdate",
    );
    first.unmount();

    updateMock.isDismissed = true;
    renderShell({ view: "settings", settingsSection: "general" });
    const aboutBtnDismissed = screen.getByRole("button", {
      name: "settings.sections.about",
    });
    expect(aboutBtnDismissed).not.toHaveAccessibleDescription();
  });

  it("lazy-loads DesktopGuideDialog from title strip and openDesktopGuide intent and wires chapter CTAs", async () => {
    const user = userEvent.setup();
    const { onSelectPage, onSelectSettingsSection } = renderShell();

    expect(screen.queryByTestId("lk-desktop-guide-dialog")).toBeNull();
    await user.click(screen.getByTestId("lk-title-guide-button"));
    expect(
      await screen.findByTestId("lk-desktop-guide-dialog"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("lk-guide-panel-overview")).toBeInTheDocument();

    await user.click(screen.getByTestId("lk-guide-cta-goHome"));
    expect(onSelectPage).toHaveBeenCalledWith("lkHome");
    await waitFor(() =>
      expect(screen.queryByTestId("lk-desktop-guide-dialog")).toBeNull(),
    );

    act(() => {
      openDesktopGuide("troubleshoot");
    });
    expect(
      await screen.findByTestId("lk-guide-panel-troubleshoot"),
    ).toBeInTheDocument();
    await user.click(screen.getByTestId("lk-guide-cta-openAboutSelfCheck"));
    expect(onSelectSettingsSection).toHaveBeenCalledWith("about");
  });

  it("B-02: MutationObserver detects skeleton handoff without full-subtree querySelectorAll scans", async () => {
    const animateSpy = vi.fn(() => ({
      cancel: vi.fn(),
      finish: vi.fn(),
      onfinish: null,
      oncancel: null,
    }));
    const originalAnimate = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate =
      animateSpy as unknown as typeof HTMLElement.prototype.animate;

    const client = createTestQueryClient();
    const mainRef = createRef<HTMLElement>();
    const qsaSpy = vi.spyOn(Element.prototype, "querySelectorAll");

    try {
      const { rerender } = render(
        <QueryClientProvider client={client}>
          <WindowChromeProvider controls={null} placement="strip">
            <LuchiKeyShell
              view="lkKeys"
              activeApp="claude"
              visibleApps={RELAY_TOOLS}
              settingsSection="general"
              mainRef={mainRef}
              onSelectApp={vi.fn()}
              onSelectPage={vi.fn()}
              onSelectSettingsSection={vi.fn()}
              onExitSettings={vi.fn()}
            >
              <header className="lk-sheet-header">keys-header</header>
              <div className="lk-page-scroll">
                <div aria-hidden="true">
                  <div className="h-12 motion-safe:animate-pulse" />
                </div>
              </div>
            </LuchiKeyShell>
          </WindowChromeProvider>
        </QueryClientProvider>,
      );

      await act(async () => {
        await Promise.resolve();
      });
      qsaSpy.mockClear();
      animateSpy.mockClear();

      rerender(
        <QueryClientProvider client={client}>
          <WindowChromeProvider controls={null} placement="strip">
            <LuchiKeyShell
              view="lkKeys"
              activeApp="claude"
              visibleApps={RELAY_TOOLS}
              settingsSection="general"
              mainRef={mainRef}
              onSelectApp={vi.fn()}
              onSelectPage={vi.fn()}
              onSelectSettingsSection={vi.fn()}
              onExitSettings={vi.fn()}
            >
              <header className="lk-sheet-header">keys-header</header>
              <div className="lk-page-scroll">
                <section data-testid="real-keys-list-shallow">
                  real-keys
                </section>
              </div>
            </LuchiKeyShell>
          </WindowChromeProvider>
        </QueryClientProvider>,
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(qsaSpy).not.toHaveBeenCalled();
      expect(animateSpy).toHaveBeenCalledWith(
        [{ opacity: 0.65 }, { opacity: 1 }],
        { duration: 160, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      );
    } finally {
      qsaSpy.mockRestore();
      HTMLElement.prototype.animate = originalAnimate;
    }
  });
});
