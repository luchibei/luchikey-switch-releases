import { useLayoutEffect, useState } from "react";

/**
 * 列表（含左右内边距，即 clientWidth）比这个窄时卡面缩小一档（效果图注：窗口 1100 宽以下用 168）。
 * Windows 默认窗口 1100 宽时白纸 776px，减去常显的 8px 滚动条槽，列表 768px，用大卡面；
 * 窗口窄到约 1090 以下就换小卡面（最小 1000 宽时列表 668px）。阈值比 768 少留 8px：
 * 系统缩放下宽度会差一两个像素，默认大小的窗口不能落到小卡面。
 * 按列表自己的宽度判断，不按视口断点：白纸的宽度还取决于钱包栏。
 */
const COMPACT_BELOW_PX = 760;

/**
 * 量列表宽度，返回 [回调 ref, 是否紧凑]。在绘制前量（不会先闪一下宽版）；量不到
 * （jsdom、元素还没显示）时按宽版排。只有跨过阈值时才触发重新渲染。
 */
export function useCompactRows<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null);
  const [compact, setCompact] = useState(false);

  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      setCompact(width > 0 && width < COMPACT_BELOW_PX);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return [setElement, compact] as const;
}
