import { useEffect, useRef, useState, type RefObject } from "react";

/** 离视口多近开始拉正文、多近算「在眼前」 */
const PRELOAD_MARGIN = "200px";
/** 停留多久才拉：快速滚过的卡不拉 */
const DWELL_MS = 150;
/** 页面自己滚动的区域（作品页在它里面） */
const SCROLL_ROOT_SELECTOR = ".lk-page-scroll";

export interface NearViewport {
  /** 到过视口附近（提前 200px、停留 150ms）：到过一次就一直是 true（拉过的正文留着） */
  reached: boolean;
  /** 现在就在视口附近（提前 200px，不等停留）：离开后卸掉 iframe，动画不在看不见的地方跑 */
  visible: boolean;
}

/**
 * 卡片和视口的距离。没有 IntersectionObserver 的环境两个都当作 true（照 SessionImage）。
 * 作品页在 lk-page-scroll 里滚动：用它当 root，提前量才算在滚动区上。
 * reached 之后继续观察，visible 跟着滚动变。
 */
export function useNearViewport<T extends Element>(): [
  RefObject<T>,
  NearViewport,
] {
  const ref = useRef<T>(null);
  const [state, setState] = useState<NearViewport>(() => {
    const unsupported = typeof IntersectionObserver === "undefined";
    return { reached: unsupported, visible: unsupported };
  });

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reached = false;
    const stopTimer = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries[entries.length - 1]?.isIntersecting ?? false;
        setState((previous) =>
          previous.visible === visible ? previous : { ...previous, visible },
        );
        if (!visible) {
          stopTimer();
          return;
        }
        if (!reached && timer === undefined) {
          timer = setTimeout(() => {
            timer = undefined;
            reached = true;
            setState((previous) =>
              previous.reached ? previous : { ...previous, reached: true },
            );
          }, DWELL_MS);
        }
      },
      {
        root: element.closest(SCROLL_ROOT_SELECTOR),
        rootMargin: PRELOAD_MARGIN,
      },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      stopTimer();
    };
  }, []);

  return [ref, state];
}
