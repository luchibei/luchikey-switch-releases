import {
  createContext,
  useCallback,
  useContext,
  useState,
  useSyncExternalStore,
} from "react";

/**
 * 窗口窄（按 CSS 像素，已经算上「界面缩放」）时钱包栏收成一条图标轨，白纸多出 200 多像素：
 * 280 宽的钱包栏在 1000 宽的窗口里只给页面留 676，放大到 110% / 125%（或 macOS 900 宽）就
 * 只剩 500 多，上游页面挤不下。100% 缩放、最小 1000 宽的窗口不收；留 20px 余量避免 Windows
 * 边框或亚像素舍入（innerWidth = 999）误触发收起。
 */
const RAIL_QUERY = "(max-width: 979px)";

function subscribe(onChange: () => void): () => void {
  const list = window.matchMedia?.(RAIL_QUERY);
  if (!list) return () => undefined;
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

function isNarrow(): boolean {
  return window.matchMedia?.(RAIL_QUERY).matches ?? false;
}

/** 窗口现在是不是窄到要收成图标轨（跟着窗口大小和缩放变） */
export function useNarrowWindow(): boolean {
  return useSyncExternalStore(subscribe, isNarrow, () => false);
}

/** 用户自己点了「收起钱包栏」（记在本机，下次打开还是收起的） */
const COLLAPSED_STORAGE_KEY = "luchikey-wallet-collapsed";

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** 标题条上的「收起 / 展开钱包栏」：宽窗口里也能收成图标轨，给页面多留地方 */
export function useCollapsedWallet(): [boolean, (collapsed: boolean) => void] {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const update = useCallback((next: boolean) => {
    setCollapsed(next);
    try {
      if (next) localStorage.setItem(COLLAPSED_STORAGE_KEY, "1");
      else localStorage.removeItem(COLLAPSED_STORAGE_KEY);
    } catch {
      // 存不进去（隐私模式之类）只影响下次打开，这次照样收起
    }
  }, []);
  return [collapsed, update];
}

/** 外壳把「收成图标轨」往下传给钱包栏、设置目录里的各个部件 */
export const ShellRailContext = createContext(false);

export function useShellRail(): boolean {
  return useContext(ShellRailContext);
}
