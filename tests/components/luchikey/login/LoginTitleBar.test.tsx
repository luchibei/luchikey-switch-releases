import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { http, HttpResponse } from "msw";
import { server } from "../../../msw/server";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { WindowControlsContext } from "@/components/shell/AppPageHeader";
import { ThemeProvider } from "@/components/theme-provider";
import { LoginTitleBar } from "@/components/luchikey/login/LoginTitleBar";

const originalMatchMedia = window.matchMedia;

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
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

describe("LoginTitleBar", () => {
  it("renders the appearance menu inside ThemeProvider and switches themes", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("http://tauri.local/set_window_theme", () =>
        HttpResponse.json(null),
      ),
    );

    render(
      <ThemeProvider defaultTheme="system" storageKey="test-lk-login-theme">
        <LoginTitleBar />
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
    await act(() => new Promise((resolve) => window.setTimeout(resolve, 220)));

    await user.click(screen.getByRole("button", { name: "外观" }));
    const systemItem = await screen.findByRole("menuitemradio", {
      name: "跟随系统",
    });
    await user.click(systemItem);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("omits the appearance button when ThemeProvider is absent", () => {
    render(<LoginTitleBar />);
    expect(screen.queryByRole("button", { name: "外观" })).toBeNull();
  });

  it("renders the language menu button and lists language options", async () => {
    const user = userEvent.setup();
    render(<LoginTitleBar />);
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

  it("places language and theme buttons before custom window controls", () => {
    render(
      <ThemeProvider defaultTheme="system" storageKey="test-lk-login-order">
        <WindowControlsContext.Provider
          value={<button type="button">close-window</button>}
        >
          <LoginTitleBar />
        </WindowControlsContext.Provider>
      </ThemeProvider>,
    );

    const buttons = screen.getAllByRole("button");
    const langIdx = buttons.findIndex((b) =>
      (b.getAttribute("aria-label") ?? "").includes("界面语言："),
    );
    const themeIdx = buttons.findIndex(
      (b) => b.getAttribute("aria-label") === "外观",
    );
    const closeIdx = buttons.findIndex((b) => b.textContent === "close-window");

    expect(langIdx).toBeGreaterThanOrEqual(0);
    expect(themeIdx).toBeGreaterThan(langIdx);
    expect(closeIdx).toBeGreaterThan(themeIdx);
  });
});
