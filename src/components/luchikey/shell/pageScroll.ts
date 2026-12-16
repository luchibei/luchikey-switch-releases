/** 页面自己的滚动区：页头下面那块（各页的 .lk-page-scroll，样式见 shell.css） */
const PAGE_SCROLL_SELECTOR = ".lk-page-scroll";

/**
 * 把页面滚到 element 的上沿（上面留 margin 的空）：只滚页面自己的滚动区。
 *
 * 不用 scrollIntoView：它会连带滚动所有能滚的祖先。外壳的白纸 main 是 overflow-hidden，
 * 用户滚不动它，程序却能把它滚上去——页头被推出白纸、底下空出一截，离开这一页之前都回不来。
 * 不在页面滚动区里（单测、外壳关着）时什么也不做。
 */
export function scrollPageToElement(element: HTMLElement, margin = 0): void {
  const scroller = element.closest<HTMLElement>(PAGE_SCROLL_SELECTOR);
  if (!scroller) return;
  const offset =
    element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  scroller.scrollTop += offset - margin;
}
