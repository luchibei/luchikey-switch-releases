import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LuchiKeyWhatsNewDialog } from "@/components/luchikey/LuchiKeyWhatsNewDialog";
import {
  LUCHIKEY_WHATS_NEW,
  LUCHIKEY_WHATS_NEW_STORAGE_KEY,
} from "@/config/luchikeyWhatsNew";
import {
  isPopupsDeferredThisSession,
  resetPopupDeferForTest,
} from "@/components/luchikey/notices/noticeSession";

const getVersionMock = vi.fn<() => Promise<string>>();

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: () => getVersionMock(),
}));

describe("LuchiKeyWhatsNewDialog", () => {
  beforeEach(() => {
    window.localStorage.clear();
    getVersionMock.mockReset();
    resetPopupDeferForTest();
  });

  it("does not pop up on a fresh install and records the current version silently", async () => {
    getVersionMock.mockResolvedValue("1.0.57");
    render(<LuchiKeyWhatsNewDialog />);

    await waitFor(() => {
      expect(window.localStorage.getItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY)).toBe(
        "1.0.57",
      );
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows release highlights after upgrading and persists confirmation", async () => {
    window.localStorage.setItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY, "1.0.56");
    getVersionMock.mockResolvedValue("1.0.57");
    const user = userEvent.setup();

    render(<LuchiKeyWhatsNewDialog />);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/1\.0\.57/)).toBeInTheDocument();

    const confirmBtn = screen.getByRole("button", { name: /知道了|Got it/i });
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(window.localStorage.getItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY)).toBe(
      "1.0.57",
    );
  });

  it("stays hidden when the current version has already been seen", async () => {
    window.localStorage.setItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY, "1.0.57");
    getVersionMock.mockResolvedValue("1.0.57");

    render(<LuchiKeyWhatsNewDialog />);

    await waitFor(() => {
      expect(getVersionMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders Traditional Chinese bullet highlights when language is zh-TW", async () => {
    const i18next = (await import("i18next")).default;
    const prevLang = i18next.language;
    await i18next.changeLanguage("zh-TW");
    try {
      window.localStorage.setItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY, "1.0.57");
      getVersionMock.mockResolvedValue("1.0.58");

      render(<LuchiKeyWhatsNewDialog />);

      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(
        screen.getByText("首頁卡片與快捷欄接入一鍵重啟桌面版"),
      ).toBeInTheDocument();
    } finally {
      await i18next.changeLanguage(prevLang || "zh");
    }
  });

  it("renders Traditional Chinese highlights for v1.0.59", async () => {
    const i18next = (await import("i18next")).default;
    const prevLang = i18next.language;
    await i18next.changeLanguage("zh-TW");
    try {
      window.localStorage.setItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY, "1.0.58");
      getVersionMock.mockResolvedValue("1.0.59");

      render(<LuchiKeyWhatsNewDialog />);

      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(
        screen.getByText("頂欄升級為「工作台」文字入口"),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/頂部選單欄原本的純圖示生圖按鈕升級為/),
      ).toBeInTheDocument();
    } finally {
      await i18next.changeLanguage(prevLang || "zh");
    }
  });

  it("defers while another blocking notice is open and defers session popups when shown", async () => {
    window.localStorage.setItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY, "1.0.56");
    getVersionMock.mockResolvedValue("1.0.57");

    const { rerender } = render(<LuchiKeyWhatsNewDialog deferred />);
    await waitFor(() => {
      expect(getVersionMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(isPopupsDeferredThisSession()).toBe(false);
    expect(window.localStorage.getItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY)).toBe(
      "1.0.56",
    );

    rerender(<LuchiKeyWhatsNewDialog deferred={false} />);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(isPopupsDeferredThisSession()).toBe(true);
  });

  it("waits for waitForDeferred and does not close mid-read if deferred turns true after opening", async () => {
    window.localStorage.setItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY, "1.0.56");
    getVersionMock.mockResolvedValue("1.0.57");

    const { rerender } = render(
      <LuchiKeyWhatsNewDialog waitForDeferred deferred={false} />,
    );
    await waitFor(() => {
      expect(getVersionMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    rerender(
      <LuchiKeyWhatsNewDialog waitForDeferred={false} deferred={false} />,
    );
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    rerender(<LuchiKeyWhatsNewDialog waitForDeferred={false} deferred />);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("enforces the 450ms cooldown after deferred flips from true to false (hidden at 449ms, shown at 450ms)", async () => {
    vi.useFakeTimers();
    try {
      window.localStorage.setItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY, "1.0.56");
      getVersionMock.mockResolvedValue("1.0.57");

      const { rerender } = render(<LuchiKeyWhatsNewDialog deferred />);
      await vi.advanceTimersByTimeAsync(0);
      expect(getVersionMock).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

      rerender(<LuchiKeyWhatsNewDialog deferred={false} />);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(isPopupsDeferredThisSession()).toBe(false);

      await vi.advanceTimersByTimeAsync(449);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(isPopupsDeferredThisSession()).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(isPopupsDeferredThisSession()).toBe(true);

      // Once shown, turning deferred back on does not close it mid-read
      rerender(<LuchiKeyWhatsNewDialog deferred />);
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("defines non-empty zh, zh-TW, and en copy for every whats-new entry including 1.0.76, 1.0.73 and 1.0.72 without leaked internal identifiers", () => {
    expect(LUCHIKEY_WHATS_NEW["1.0.76"]).toBeDefined();
    expect(LUCHIKEY_WHATS_NEW["1.0.73"]).toBeDefined();
    expect(LUCHIKEY_WHATS_NEW["1.0.72"]).toBeDefined();
    expect(JSON.stringify(LUCHIKEY_WHATS_NEW["1.0.74"])).not.toContain(
      "zero billing risk",
    );
    expect(JSON.stringify(LUCHIKEY_WHATS_NEW["1.0.75"])).not.toContain(
      "fast_connect=true",
    );
    for (const [version, entry] of Object.entries(LUCHIKEY_WHATS_NEW)) {
      expect(entry.version).toBe(version);
      expect(entry.items.length).toBeGreaterThan(0);
      for (const item of entry.items) {
        for (const lang of ["zh", "zh-TW", "en"] as const) {
          expect(item.title[lang]?.trim().length).toBeGreaterThan(0);
          expect(item.detail[lang]?.trim().length).toBeGreaterThan(0);
        }
      }
    }
  });

  it("does not open on top of an already-open alertdialog", async () => {
    const alertDialog = document.createElement("div");
    alertDialog.setAttribute("role", "alertdialog");
    alertDialog.setAttribute("data-state", "open");
    document.body.appendChild(alertDialog);
    try {
      window.localStorage.setItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY, "1.0.75");
      getVersionMock.mockResolvedValue("1.0.76");
      render(<LuchiKeyWhatsNewDialog />);
      await waitFor(() => expect(getVersionMock).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    } finally {
      alertDialog.remove();
    }
  });

  it("lazy-loads luchikeyWhatsNew only on upgrades and renders dark-safe lk-panel cards", async () => {
    const source = readFileSync(
      path.resolve(
        __dirname,
        "../../../src/components/luchikey/LuchiKeyWhatsNewDialog.tsx",
      ),
      "utf8",
    );
    // Zero static runtime import of @/config/luchikeyWhatsNew (type-only import allowed)
    expect(source).not.toMatch(
      /^import\s+(?!type\b)[^;]*from\s+["']@\/config\/luchikeyWhatsNew["']/m,
    );
    expect(source).toMatch(
      /import\(\s*["']@\/config\/luchikeyWhatsNew["']\s*\)/,
    );

    window.localStorage.setItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY, "1.0.72");
    getVersionMock.mockResolvedValue("1.0.73");
    render(<LuchiKeyWhatsNewDialog />);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/1\.0\.73/);
    expect(screen.getByTestId("lk-whats-new-hero")).toBeInTheDocument();
    const cards = dialog.querySelectorAll("li");
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      expect(card.className).toContain("lk-panel");
      expect(card.className).not.toContain("bg-muted/40");
    }
  });

  it("renders a top-right close button that dismisses the dialog and records the version", async () => {
    window.localStorage.setItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY, "1.0.77");
    getVersionMock.mockResolvedValue("1.0.78");
    const user = userEvent.setup();

    render(<LuchiKeyWhatsNewDialog />);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    const closeBtn = screen.getByRole("button", { name: /关闭|Close/i });
    await user.click(closeBtn);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(window.localStorage.getItem(LUCHIKEY_WHATS_NEW_STORAGE_KEY)).toBe(
      "1.0.78",
    );
  });
});
