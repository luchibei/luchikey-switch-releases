import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { http, HttpResponse } from "msw";
import { QueryClientProvider } from "@tanstack/react-query";
import { server } from "../../../msw/server";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { WindowControlsContext } from "@/components/shell/AppPageHeader";
import { ThemeProvider } from "@/components/theme-provider";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const account = vi.hoisted(() => ({
  signedIn: false,
  status: undefined as
    | {
        user: { email: string } | null;
        host?: string;
        effectiveOrigin?: string;
      }
    | undefined,
  openLogin: vi.fn(),
  signOut: vi.fn(),
}));
const update = vi.hoisted(() => ({ hasUpdate: false }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => () => {},
}));
vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => ({ hasUpdate: update.hasUpdate, updateInfo: null }),
}));
vi.mock("@/lib/toast", () => ({ toast }));
// 公告的铃铛要 react-query，自己有测试（tests/components/luchikey/notices/NoticeBell.test.tsx）
vi.mock("@/components/luchikey/notices/NoticeBell", () => ({
  NoticeBell: () => null,
}));
// 账号菜单里的「我的工单」要 react-query 和公开设置：这里当工单没开
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ enabled: false, openTickets: vi.fn() }),
}));
vi.mock("@/components/luchikey/account/supportQueries", () => ({
  useTicketSummary: () => ({ data: undefined }),
}));
vi.mock("@/components/luchikey/account/statusQueries", () => ({
  useChannelStatusOverview: () => ({ data: undefined, monitorEnabled: false }),
}));

import { TitleStrip } from "@/components/luchikey/shell/TitleStrip";

function renderStrip({
  inSettings = false,
  controls = null,
}: { inSettings?: boolean; controls?: ReactNode } = {}) {
  const onOpenSettings = vi.fn();
  const onOpenAccount = vi.fn();
  render(
    <WindowControlsContext.Provider value={controls}>
      <TitleStrip
        inSettings={inSettings}
        onOpenSettings={onOpenSettings}
        onOpenAccount={onOpenAccount}
      />
    </WindowControlsContext.Provider>,
  );
  return { onOpenSettings, onOpenAccount };
}

/** 登录着：点开账号胶囊的菜单，选「退出登录」，等确认框出来 */
async function chooseSignOut(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole("button", { name: "已登录：smoke@example.com" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "退出登录" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("退出 LuchiKey 账号？");
  return dialog;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle(
    "zh",
    "translation",
    { settings: { themeSystem: "跟随系统" } },
    true,
    true,
  );
});

beforeEach(() => {
  account.signedIn = false;
  account.status = undefined;
  update.hasUpdate = false;
});

describe("TitleStrip", () => {
  it("shows the wordmark and opens settings from the round button", async () => {
    const user = userEvent.setup();
    const { onOpenSettings } = renderStrip();
    expect(screen.getByText("LuchiKey")).toBeInTheDocument();
    const settings = screen.getByRole("button", { name: "nav.settings" });
    expect(settings).not.toHaveAttribute("aria-current");

    await user.click(settings);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("marks settings as open and says when there is a new version", () => {
    update.hasUpdate = true;
    renderStrip({ inSettings: true });
    expect(
      screen.getByRole("button", { name: "nav.settingsHasUpdate" }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("offers sign-in when signed out", async () => {
    const user = userEvent.setup();
    renderStrip();
    expect(screen.queryByRole("button", { name: /^已登录/ })).toBeNull();

    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(account.openLogin).toHaveBeenCalledTimes(1);
  });

  it("shows the account and signs out after confirming", async () => {
    const user = userEvent.setup();
    account.signedIn = true;
    account.status = { user: { email: "smoke@example.com" } };
    account.signOut.mockResolvedValue(undefined);
    renderStrip();
    expect(
      screen.getByRole("button", { name: "已登录：smoke@example.com" }),
    ).toHaveTextContent("smoke@example.com");

    const dialog = await chooseSignOut(user);
    await user.click(within(dialog).getByRole("button", { name: "退出登录" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("已退出登录"),
    );
    expect(account.signOut).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("opens Account & security from the account menu", async () => {
    const user = userEvent.setup();
    account.signedIn = true;
    account.status = { user: { email: "smoke@example.com" } };
    const { onOpenAccount } = renderStrip();
    await user.click(
      screen.getByRole("button", { name: "已登录：smoke@example.com" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "账号与安全" }),
    );
    expect(onOpenAccount).toHaveBeenCalledTimes(1);
  });

  it("keeps the confirmation open and explains a failed sign-out", async () => {
    const user = userEvent.setup();
    account.signedIn = true;
    account.status = { user: { email: "smoke@example.com" } };
    account.signOut.mockRejectedValue({ kind: "network", message: "offline" });
    renderStrip();

    const dialog = await chooseSignOut(user);
    await user.click(within(dialog).getByRole("button", { name: "退出登录" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "连不上 LuchiKey，请检查网络或代理设置",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("puts the in-app window controls at the end of the strip", () => {
    renderStrip({ controls: <button type="button">最小化</button> });
    const minimize = screen.getByRole("button", { name: "最小化" });
    expect(minimize.parentElement).toHaveAttribute(
      "data-window-controls",
      "strip",
    );
    const strip = screen.getByRole("banner");
    expect(strip).toContainElement(minimize);
    // 自绘窗口按钮时没有系统标题栏：整条一定能拖窗口
    expect(strip).toHaveAttribute("data-tauri-drag-region");
  });

  it("leaves the window controls to the system when there are none in the app", () => {
    renderStrip();
    expect(document.querySelector("[data-window-controls]")).toBeNull();
  });

  it("renders a cached inline png avatar and ignores unsafe urls", () => {
    account.signedIn = true;
    account.status = { user: { email: "smoke@example.com" } };
    const safeClient = createTestQueryClient();
    const safePng = "data:image/png;base64,iVBORw0KGgo=";
    safeClient.setQueryData(relayQueryKeys.profile, {
      id: 1,
      email: "smoke@example.com",
      avatarUrl: safePng,
    });
    const { container, unmount } = render(
      <QueryClientProvider client={safeClient}>
        <TitleStrip inSettings={false} onOpenSettings={vi.fn()} />
      </QueryClientProvider>,
    );
    const img = container.querySelector('img[src="' + safePng + '"]');
    expect(img).not.toBeNull();
    unmount();

    const unsafeClient = createTestQueryClient();
    unsafeClient.setQueryData(relayQueryKeys.profile, {
      id: 1,
      email: "smoke@example.com",
      avatarUrl: "data:image/svg+xml;base64,PHN2Zz4=",
    });
    const unsafeRender = render(
      <QueryClientProvider client={unsafeClient}>
        <TitleStrip inSettings={false} onOpenSettings={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(
      unsafeRender.container.querySelector("img[src^='data:']"),
    ).toBeNull();
    expect(unsafeRender.getByText("S")).toBeInTheDocument();
  });

  it("lets users pick system, light or dark theme from the appearance menu", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("http://tauri.local/set_window_theme", () =>
        HttpResponse.json(null),
      ),
    );
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      render(
        <ThemeProvider defaultTheme="system" storageKey="test-lk-theme">
          <TitleStrip inSettings={false} onOpenSettings={vi.fn()} />
        </ThemeProvider>,
      );
      await user.click(screen.getByRole("button", { name: "外观" }));
      const darkItem = await screen.findByRole("menuitemradio", {
        name: "深色",
      });
      await user.click(darkItem);
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      // DropdownMenu 有 200ms 过渡保护锁（overlay-animation-guard.ts），等锁释放后再点第二次
      await act(
        () => new Promise((resolve) => window.setTimeout(resolve, 220)),
      );

      await user.click(screen.getByRole("button", { name: "外观" }));
      const systemItem = await screen.findByRole("menuitemradio", {
        name: "跟随系统",
      });
      await user.click(systemItem);
      expect(document.documentElement.classList.contains("dark")).toBe(false);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("shows the quick language menu button and lists English", async () => {
    const user = userEvent.setup();
    render(<TitleStrip inSettings={false} onOpenSettings={vi.fn()} />);
    const langBtn = screen.getByRole("button", {
      name: /界面语言：/,
    });
    await user.click(langBtn);
    expect(
      await screen.findByRole("menuitemradio", {
        name: /English|settings\.languageOptionEnglish/,
      }),
    ).toBeInTheDocument();
  });

  it("keeps the Mirror Origin switcher visible on narrow widths when signed out or gatewayOffline, and aligns breakpoints at 980px/1080px (UX-02 / UX-19)", () => {
    server.use(
      http.post("http://tauri.local/set_window_theme", () =>
        HttpResponse.json(null),
      ),
    );
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      account.signedIn = false;
      account.status = { user: null, host: "sub2api.luchi.cc" };
      const { unmount } = render(
        <ThemeProvider defaultTheme="system" storageKey="test-lk-theme-narrow">
          <TitleStrip inSettings={false} onOpenSettings={vi.fn()} />
        </ThemeProvider>,
      );
      const signedOutBtn = screen.getByTestId("lk-title-mirror-badge");
      expect(signedOutBtn.className).not.toContain("hidden");
      // UX-19: 未登录态下语言与外观钮同样在 <1080px 收起以保留 900px 拖拽留白
      expect(
        screen.getByRole("button", { name: /界面语言：/ }).className,
      ).toContain("hidden min-[1080px]:inline-flex");
      expect(screen.getByRole("button", { name: "外观" }).className).toContain(
        "hidden min-[1080px]:inline-flex",
      );
      unmount();

      account.signedIn = true;
      account.status = {
        user: { email: "smoke@example.com" },
        host: "sub2api.luchi.cc",
      };
      const { rerender } = render(
        <TitleStrip inSettings={false} onOpenSettings={vi.fn()} />,
      );
      const signedInBtn = screen.getByTestId("lk-title-mirror-badge");
      expect(signedInBtn.className).toContain("hidden min-[980px]:inline-flex");

      // UX-02: 网关离线时即使已登录，也不得在窄窗隐藏镜像切换入口
      rerender(
        <TitleStrip
          inSettings={false}
          onOpenSettings={vi.fn()}
          gatewayOffline
        />,
      );
      expect(
        screen.getByTestId("lk-title-mirror-badge").className,
      ).not.toContain("hidden");
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("shows the desktop guide button only when onOpenGuide is provided", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <TitleStrip inSettings={false} onOpenSettings={vi.fn()} />,
    );
    expect(screen.queryByTestId("lk-title-guide-button")).toBeNull();

    const onOpenGuide = vi.fn();
    rerender(
      <TitleStrip
        inSettings={false}
        onOpenSettings={vi.fn()}
        onOpenGuide={onOpenGuide}
      />,
    );
    const guideBtn = screen.getByTestId("lk-title-guide-button");
    expect(guideBtn).toHaveAccessibleName("使用教程");
    await user.click(guideBtn);
    expect(onOpenGuide).toHaveBeenCalledTimes(1);
  });

  it("collapses signed-in account email below 840px to protect narrow/125% zoom title strip layout (B-09)", () => {
    account.signedIn = true;
    account.status = { user: { email: "smoke@example.com" } };
    renderStrip({ controls: <button type="button">关闭</button> });
    const accountBtn = screen.getByRole("button", {
      name: "已登录：smoke@example.com",
    });
    const emailSpan = within(accountBtn).getByText("smoke@example.com");
    expect(emailSpan.className).toContain("hidden");
    expect(emailSpan.className).toContain("min-[840px]:inline");
  });
});
