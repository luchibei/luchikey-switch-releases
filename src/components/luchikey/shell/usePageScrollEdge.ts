import { useEffect } from "react";

/** 页面滚动区（页头下面那块）的类名；样式见 shell.css */
const PAGE_SCROLL_CLASS = "lk-page-scroll";
/** 打在滚动区自己身上：它前面的页头据此在下沿显示分隔线（shell.css 用 :has 找） */
const SCROLLED_ATTR = "data-lk-scrolled";
/** 滚过这么多像素才算滚动了，免得触控板轻轻一碰就闪一下线 */
const SCROLLED_MIN_PX = 2;

function markScrolled(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (!target.classList.contains(PAGE_SCROLL_CLASS)) return;
  target.toggleAttribute(SCROLLED_ATTR, target.scrollTop > SCROLLED_MIN_PX);
}

/**
 * 页面往下滚时，在页头下沿出一道细线和淡阴影：内容像是从页头底下滑过，而不是被一刀切掉。
 * 滚动事件不冒泡，所以在捕获阶段统一听；只改一个属性，不触发 React 重渲染。
 * 属性不能打在父元素上：页面是 Fragment，父元素是跨页常驻的白纸 main，换页后线会留在新页面上。
 * 打在滚动区上，换页时它随旧页面一起销毁。
 */
export function usePageScrollEdge(): void {
  useEffect(() => {
    const options = { capture: true, passive: true } as const;
    document.addEventListener("scroll", markScrolled, options);
    return () => document.removeEventListener("scroll", markScrolled, options);
  }, []);
}
