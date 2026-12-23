import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LuchiKeyWhatsNewDialog } from "@/components/luchikey/LuchiKeyWhatsNewDialog";
import { LUCHIKEY_WHATS_NEW_STORAGE_KEY } from "@/config/luchikeyWhatsNew";

const getVersionMock = vi.fn<() => Promise<string>>();

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: () => getVersionMock(),
}));

describe("LuchiKeyWhatsNewDialog", () => {
  beforeEach(() => {
    window.localStorage.clear();
    getVersionMock.mockReset();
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
});
