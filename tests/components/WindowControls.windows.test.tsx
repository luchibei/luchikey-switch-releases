import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const windowState = { maximized: false };
const platform = { windows: true };

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => windowState.maximized,
    onResized: async () => () => {},
    minimize: async () => {},
    toggleMaximize: async () => {
      windowState.maximized = !windowState.maximized;
    },
    close: async () => {},
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform")>()),
  isWindows: () => platform.windows,
}));

/** 字体查过一次就记在模块里：每个用例重新载入，从头查 */
async function renderControls() {
  const { WindowControls } = await import("@/components/shell/WindowControls");
  render(<WindowControls />);
  // 等最大化状态、字体检查这两个 Promise 落地
  await act(async () => {});
}

const glyphOf = (name: string) =>
  screen
    .getByRole("button", { name })
    .querySelector<HTMLElement>("[data-caption-glyph]");

describe("WindowControls on Windows", () => {
  beforeEach(() => {
    vi.resetModules();
    windowState.maximized = false;
    platform.windows = true;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws the system caption glyphs and keeps the button names", async () => {
    await renderControls();

    expect(glyphOf("header.windowMinimize")).toHaveTextContent("\u{E921}");
    expect(glyphOf("header.windowMaximize")).toHaveTextContent("\u{E922}");
    expect(glyphOf("header.windowClose")).toHaveTextContent("\u{E8BB}");
    for (const glyph of document.querySelectorAll("[data-caption-glyph]")) {
      expect(glyph).toHaveAttribute("aria-hidden", "true");
    }
    expect(
      screen.getByRole("button", { name: "header.windowClose" }),
    ).toHaveAttribute("data-window-close");
    expect(
      screen.getByRole("button", { name: "header.windowMinimize" }),
    ).not.toHaveAttribute("data-window-close");
  });

  it("switches to the restore glyph once the window is maximized", async () => {
    await renderControls();

    fireEvent.click(
      screen.getByRole("button", { name: "header.windowMaximize" }),
    );

    await waitFor(() =>
      expect(glyphOf("header.windowRestore")).toHaveTextContent("\u{E923}"),
    );
  });

  it("checks both Segoe fonts once and keeps the glyphs when one is there", async () => {
    const load = vi.fn().mockResolvedValue(undefined);
    const FontFaceStub = vi.fn(function () {
      return { load };
    });
    vi.stubGlobal("FontFace", FontFaceStub);

    await renderControls();
    await renderControls();

    expect(FontFaceStub).toHaveBeenCalledTimes(1);
    expect(FontFaceStub).toHaveBeenCalledWith(
      "lk-caption-glyphs-probe",
      'local("Segoe Fluent Icons"), local("Segoe MDL2 Assets")',
    );
    expect(document.querySelectorAll("[data-caption-glyph]")).toHaveLength(6);
  });

  it("falls back to the outline icons when neither Segoe font is installed", async () => {
    vi.stubGlobal(
      "FontFace",
      vi.fn(function () {
        return { load: () => Promise.reject(new Error("font not found")) };
      }),
    );

    await renderControls();

    await waitFor(() =>
      expect(document.querySelector("[data-caption-glyph]")).toBeNull(),
    );
    const close = screen.getByRole("button", { name: "header.windowClose" });
    expect(close.querySelector("svg")).not.toBeNull();
    expect(close).toHaveAttribute("data-window-close");
  });

  it("keeps the outline icons off Windows without probing fonts", async () => {
    platform.windows = false;
    const FontFaceStub = vi.fn();
    vi.stubGlobal("FontFace", FontFaceStub);

    await renderControls();

    expect(document.querySelector("[data-caption-glyph]")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "header.windowMinimize" })
        .querySelector("svg"),
    ).not.toBeNull();
    expect(FontFaceStub).not.toHaveBeenCalled();
  });
});
