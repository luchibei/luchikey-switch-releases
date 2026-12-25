import { useCallback, useEffect, useRef, useState } from "react";
import { isMac } from "@/lib/platform";
import { isImeComposing } from "@/utils/domUtils";
import { SHELL_ROOT_SELECTOR } from "../shell/shellRoot";

/** 快捷键的写法（提示文字里用）：macOS 是 ⌘ K，其他是 Ctrl K */
export function shortcutLabel(key: string): string {
  return isMac() ? `⌘ ${key}` : `Ctrl ${key}`;
}

/** 读屏快捷键属性（aria-keyshortcuts）：macOS 是 Meta+K，其他是 Control+K */
export function ariaShortcut(key: string): string {
  return isMac() ? `Meta+${key}` : `Control+${key}`;
}

/** 快捷搜索快捷键的写法 */
export function paletteShortcutLabel(): string {
  return shortcutLabel("K");
}

/** 是不是打开快捷搜索的那一下：Ctrl+K（macOS 上 ⌘+K），不带 Alt、Shift */
export function isPaletteHotkey(event: KeyboardEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
    return false;
  }
  return event.key.toLowerCase() === "k" && !isImeComposing(event);
}

/** 别的对话框（或盖住窗口的登录页）开着：这时不抢它的键盘 */
function anotherLayerIsOpen(): boolean {
  const shell = document.querySelector<HTMLElement>(SHELL_ROOT_SELECTOR);
  if (shell?.inert || shell?.hasAttribute("inert")) return true;
  return (
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], [data-lk-login-overlay], [data-testid="luchikey-login-loading"]',
    ) !== null || document.body.style.overflow === "hidden"
  );
}

export interface CommandPaletteState {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** 标题条上的搜索钮用 */
  show: () => void;
}

/**
 * 快捷搜索开没开，以及全局的 Ctrl+K（macOS ⌘K）：在外壳里任何地方按都打开；已经开着再按
 * 就关掉；别的对话框开着时不打开（免得叠两层）。
 */
export function useCommandPalette(): CommandPaletteState {
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isPaletteHotkey(event)) return;
      if (openRef.current) {
        event.preventDefault();
        setOpen(false);
        return;
      }
      if (anotherLayerIsOpen()) return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const show = useCallback(() => setOpen(true), []);
  return { open, setOpen, show };
}
