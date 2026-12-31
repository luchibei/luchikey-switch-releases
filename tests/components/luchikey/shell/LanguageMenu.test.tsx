import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const settingsApi = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
}));
const providersApi = vi.hoisted(() => ({
  updateTrayMenu: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  settingsApi,
  providersApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/i18n", () => ({
  syncLanguageFromSettings: vi.fn(async (lang: string) => {
    localStorage.setItem("language", lang);
    await i18n.changeLanguage(lang);
  }),
}));

import { LanguageMenu } from "@/components/luchikey/shell/LanguageMenu";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle("en", "translation", EDITION_MESSAGES.en, true, true);
  i18n.addResourceBundle(
    "en",
    "translation",
    { settings: { languageOptionEnglish: "English" } },
    true,
    true,
  );
  i18n.addResourceBundle(
    "zh",
    "translation",
    {
      settings: {
        languageOptionChinese: "简体中文",
        languageOptionTraditionalChinese: "繁體中文",
        languageOptionEnglish: "English",
        languageOptionGerman: "Deutsch",
        languageOptionJapanese: "日本語",
        languageOptionKorean: "한국어",
        languageOptionPortuguese: "Português-BR",
        languageOptionRussian: "Русский",
        languageOptionTurkish: "Türkçe",
      },
    },
    true,
    true,
  );
});

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage("zh");
  settingsApi.get.mockReset().mockResolvedValue({
    language: "zh",
    webdavSync: { enabled: false },
    s3Sync: { enabled: false },
  });
  settingsApi.save.mockReset().mockResolvedValue(true);
  providersApi.updateTrayMenu.mockReset().mockResolvedValue(undefined);
  toast.error.mockReset();
});

afterEach(async () => {
  await i18n.changeLanguage("zh");
});

describe("LanguageMenu", () => {
  it("renders without QueryClientProvider, lists 9 languages, and saves selected language", async () => {
    const user = userEvent.setup();
    render(<LanguageMenu />);
    const trigger = screen.getByRole("button", { name: "界面语言：简体中文" });
    await user.click(trigger);

    const items = await screen.findAllByRole("menuitemradio");
    expect(items).toHaveLength(9);
    expect(
      screen.getByRole("menuitemradio", { name: "简体中文" }),
    ).toHaveAttribute("aria-checked", "true");

    await user.click(screen.getByRole("menuitemradio", { name: "English" }));
    await waitFor(() =>
      expect(settingsApi.save).toHaveBeenCalledWith({ language: "en" }),
    );
    await waitFor(() => expect(providersApi.updateTrayMenu).toHaveBeenCalled());
    expect(localStorage.getItem("language")).toBe("en");
    expect(
      screen.getByRole("button", { name: "Language: English" }),
    ).toBeInTheDocument();
  });

  it("shows error toast and keeps current language when save fails", async () => {
    settingsApi.save.mockRejectedValue(new Error("disk full"));
    const user = userEvent.setup();
    render(<LanguageMenu />);
    await user.click(
      screen.getByRole("button", { name: "界面语言：简体中文" }),
    );
    await user.click(screen.getByRole("menuitemradio", { name: "English" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining("界面语言没保存上"),
      ),
    );
    expect(i18n.language).toBe("zh");
  });
});
