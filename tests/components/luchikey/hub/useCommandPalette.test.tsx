import { afterEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useCommandPalette } from "@/components/luchikey/hub/useCommandPalette";
import { SHELL_ROOT_ATTR } from "@/components/luchikey/shell/shellRoot";

describe("useCommandPalette", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    document.body.style.overflow = "";
  });

  it("opens on Ctrl+K when no blocking layer is open", () => {
    const { result } = renderHook(() => useCommandPalette());
    expect(result.current.open).toBe(false);

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true }),
      );
    });
    expect(result.current.open).toBe(true);
  });

  it("does not open on Ctrl+K when shell root is inert", () => {
    const shell = document.createElement("div");
    shell.setAttribute(SHELL_ROOT_ATTR, "");
    shell.setAttribute("inert", "");
    document.body.appendChild(shell);

    const { result } = renderHook(() => useCommandPalette());
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true }),
      );
    });
    expect(result.current.open).toBe(false);
  });

  it("does not open on Ctrl+K when LoginOverlay is present", () => {
    const overlay = document.createElement("div");
    overlay.setAttribute("data-lk-login-overlay", "");
    document.body.appendChild(overlay);

    const { result } = renderHook(() => useCommandPalette());
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true }),
      );
    });
    expect(result.current.open).toBe(false);
  });

  it("ignores Ctrl+K while IME is composing (keyCode 229)", () => {
    const { result } = renderHook(() => useCommandPalette());
    const event = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      keyCode: 229,
    });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(result.current.open).toBe(false);
  });
});
