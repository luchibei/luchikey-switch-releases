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

/** 钱包栏展开与图标轨宽度（px） */
export const WALLET_EXPANDED_WIDTH = 280;
export const WALLET_RAIL_WIDTH = 76;
export const WALLET_TOGGLE_DURATION_MS = 200;
export const WALLET_TOGGLE_EASING = "cubic-bezier(0.2, 0, 0, 1)";
export const PAGE_FADE_DURATION_MS = 140;
export const SKELETON_REVEAL_DURATION_MS = 160;

let runningWalletToggle: {
  animation: Animation;
  cover: HTMLElement;
  walletEl: HTMLElement;
  mainEl: HTMLElement;
  currentWidth: () => number;
} | null = null;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
  );
}

function readTranslateX(element: HTMLElement): number {
  const transform = getComputedStyle(element).transform;
  if (!transform || transform === "none") return 0;
  try {
    if (typeof DOMMatrixReadOnly !== "undefined") {
      return new DOMMatrixReadOnly(transform).m41;
    }
  } catch {
    // 某些环境不支持 DOMMatrixReadOnly 时回退到正则解析 matrix(...)
  }
  const match = transform.match(/^matrix\(([^)]+)\)$/);
  if (!match) return 0;
  const parts = match[1].split(",");
  const tx = Number(parts[4]);
  return Number.isFinite(tx) ? tx : 0;
}

/** 取消正在进行的钱包栏折叠合成层盖板动画并清理 DOM */
export function cancelWalletToggle(): void {
  const active = runningWalletToggle;
  if (!active) return;
  runningWalletToggle = null;
  active.animation.cancel();
  active.cover.remove();
  active.walletEl.style.removeProperty("z-index");
  active.mainEl.style.removeProperty("z-index");
  active.mainEl.style.removeProperty("box-shadow");
}

/**
 * 钱包栏 280px ↔ 76px 合成层折叠过渡（200ms cubic-bezier(0.2, 0, 0, 1)）：
 * 布局一步到位（零帧间 width 重排），用纯 GPU transform 盖板平滑滑过差值区间，
 * 支持动画中途反切可中断，并自动遵循 prefers-reduced-motion。
 */
export function animateWalletToggle(
  walletEl: HTMLElement,
  mainEl: HTMLElement | null,
  fromWidth: number,
  toWidth: number,
): void {
  if (!mainEl || prefersReducedMotion()) {
    cancelWalletToggle();
    return;
  }

  const startWidth = runningWalletToggle
    ? runningWalletToggle.currentWidth()
    : fromWidth;
  cancelWalletToggle();

  const travel = Math.abs(toWidth - startWidth);
  if (travel < 1) return;

  const mainRect = mainEl.getBoundingClientRect();
  const rtl = getComputedStyle(walletEl).direction === "rtl";
  const expanding = toWidth > startWidth;
  const cover = document.createElement("div");
  cover.setAttribute("aria-hidden", "true");
  cover.dataset.lkWalletCover = "";

  if (typeof cover.animate !== "function") return;

  const left = rtl
    ? expanding
      ? mainRect.right
      : mainRect.right - travel
    : expanding
      ? mainRect.left - travel
      : mainRect.left;

  Object.assign(cover.style, {
    position: "fixed",
    top: `${mainRect.top}px`,
    left: `${left}px`,
    width: `${travel}px`,
    height: `${mainRect.height}px`,
    zIndex: "1",
    pointerEvents: "none",
    willChange: "transform",
    background: expanding ? "var(--lk-page)" : "var(--lk-window)",
    borderRadius: expanding
      ? rtl
        ? "0 var(--lk-radius-sheet) var(--lk-radius-sheet) 0"
        : "var(--lk-radius-sheet) 0 0 var(--lk-radius-sheet)"
      : "0",
    boxShadow: expanding
      ? rtl
        ? "1px 0 0 0 var(--lk-line)"
        : "-1px 0 0 0 var(--lk-line)"
      : rtl
        ? "-1px 0 0 0 var(--lk-line)"
        : "1px 0 0 0 var(--lk-line)",
  });

  walletEl.after(cover);
  if (expanding) {
    // 展开时 mainEl 在盖板上方，暂隐其左缘 --lk-shadow-sheet 消除盖板与白纸之间的竖向阴影缝
    mainEl.style.zIndex = "2";
    mainEl.style.boxShadow = "none";
  } else {
    walletEl.style.zIndex = "2";
  }

  const dx = (expanding ? travel : -travel) * (rtl ? -1 : 1);
  const animation = cover.animate(
    [
      { transform: "translate3d(0, 0, 0)" },
      { transform: `translate3d(${dx}px, 0, 0)` },
    ],
    { duration: WALLET_TOGGLE_DURATION_MS, easing: WALLET_TOGGLE_EASING },
  );

  const currentWidth = () => {
    const tx = readTranslateX(cover);
    return startWidth + (rtl ? -tx : tx);
  };

  runningWalletToggle = { animation, cover, walletEl, mainEl, currentWidth };
  const cleanup = () => {
    if (runningWalletToggle?.animation !== animation) return;
    runningWalletToggle = null;
    cover.remove();
    walletEl.style.removeProperty("z-index");
    mainEl.style.removeProperty("z-index");
    mainEl.style.removeProperty("box-shadow");
  };
  animation.onfinish = cleanup;
  animation.oncancel = cleanup;
}
