import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  fitPelicanScale,
  withPausedAnimations,
  type PelicanFitMode,
  type PelicanViewport,
} from "@/lib/luchikey/pelicanHtml";
import { cn } from "@/lib/utils";

/**
 * 应用里唯一放 iframe 的地方。安全边界（见 lib/luchikey/pelicanHtml.ts）：
 * - sandbox=""：不给 allow-scripts（模型写的脚本一行都不跑，主窗口里任何框架的脚本都能用到
 *   Tauri IPC），也不给 allow-same-origin（文档是不透明来源，碰不到应用的存储）；
 * - srcDoc 只收 preparePelicanArtwork 处理过的文档：head 最前面是禁止脚本和联网的 CSP，
 *   srcdoc 还继承应用的 CSP；
 * - 不能获得焦点、不接收指针事件：键盘焦点留在应用里，Esc 总能关掉对话框。
 * iframe 按作品的原尺寸渲染，外层用 transform 缩进框里。
 */
export interface PelicanFrameProps {
  doc: string;
  viewport: PelicanViewport;
  title: string;
  /** fit：缩进框里；actual：100%，外层滚动 */
  mode: PelicanFitMode;
  /** 停住 CSS 动画（系统开了减少动态效果时的缩略图） */
  paused?: boolean;
  /** 卡片里的缩略图：读屏不进框（卡片按钮已经说明了作品） */
  decorative?: boolean;
}

/** 量外框的大小，跟着变化（没有 ResizeObserver 时只量一次） */
function useBoxSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState<PelicanViewport | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      // 优先读取未受 CSS transform（如弹窗 zoom-in-95 动画）影响的布局宽高；jsdom 为 0 时再回退 rect
      let width = element.clientWidth;
      let height = element.clientHeight;
      if (width === 0 && height === 0) {
        const rect = element.getBoundingClientRect();
        width = rect.width;
        height = rect.height;
      }
      setSize((previous) =>
        previous && previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

export function PelicanFrame({
  doc,
  viewport,
  title,
  mode,
  paused = false,
  decorative = false,
}: PelicanFrameProps) {
  const [boxRef, box] = useBoxSize<HTMLDivElement>();
  const srcDoc = useMemo(
    () => (paused ? withPausedAnimations(doc) : doc),
    [doc, paused],
  );
  const scale = box ? fitPelicanScale(viewport, box, mode) : 0;

  return (
    <div
      ref={boxRef}
      data-testid="lk-pelican-frame"
      className={cn(
        "flex h-full w-full",
        mode === "fit" ? "overflow-hidden" : "overflow-visible",
      )}
    >
      {/* 外层占缩放后的大小；auto 外边距：比框小时居中，比框大时从左上角开始（能滚到） */}
      <div
        className="relative m-auto shrink-0 overflow-hidden"
        style={{
          width: viewport.width * scale,
          height: viewport.height * scale,
          visibility: box ? "visible" : "hidden",
        }}
      >
        <iframe
          sandbox=""
          srcDoc={srcDoc}
          title={title}
          referrerPolicy="no-referrer"
          tabIndex={-1}
          aria-hidden={decorative || undefined}
          scrolling="no"
          className="absolute left-0 top-0 block border-0"
          style={{
            width: viewport.width,
            height: viewport.height,
            transform: `scale(${scale})`,
            transformOrigin: "0 0",
            pointerEvents: "none",
          }}
        />
      </div>
    </div>
  );
}
