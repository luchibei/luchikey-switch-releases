import { useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export type ChannelHealthState = "ok" | "degraded" | "down" | "unknown";

export interface StatusStripCell {
  key: string;
  state: ChannelHealthState;
  label: string;
  detail?: string;
  /** 这一格还在统计中：轻微闪烁（遵守减少动态效果），默认关 */
  pulse?: boolean;
}

export interface StatusStripProps {
  cells: readonly StatusStripCell[];
  ariaLabel: string;
  emptyText?: string;
  className?: string;
}

/*
 * 每种状态既有颜色又有高低（不只靠颜色）：正常满格，性能下降矮一截，服务异常只剩底下一小段，
 * 没有请求是贴底的一条细线。整格仍是 24px 高的按钮，点击区和焦点框不变。
 * 「性能下降」用 warn-cell（比圆点深一档）：浅色行底上也有 3:1。
 */
const STATE_FILL: Record<ChannelHealthState, string> = {
  ok: "bg-[var(--lk-status-ok-dot)]",
  degraded: "bg-[var(--lk-status-warn-cell)]",
  down: "bg-[var(--lk-status-exhausted-dot)]",
  unknown: "bg-[var(--lk-status-off-dot)]",
};

const CELL_HEIGHT: Record<ChannelHealthState, string> = {
  ok: "h-full",
  degraded: "h-4",
  down: "h-2",
  unknown: "h-0.5",
};

/** 图例里的小竖条：和格子同样的颜色、同样的高低比例 */
const SWATCH_HEIGHT: Record<ChannelHealthState, string> = {
  ok: "h-3",
  degraded: "h-2",
  down: "h-1",
  unknown: "h-0.5",
};

/**
 * 通道健康条带（支持 V2 samples / V3 90 格 / V1 片段）：
 * hover 或键盘聚焦某格时显示当格时间、可用率或主要报错，使用 roving tabIndex + 左右方向键巡检。
 */
export function StatusStrip({
  cells,
  ariaLabel,
  emptyText,
  className,
}: StatusStripProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const cellRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const detailId = useId();
  const safeFocusIndex =
    cells.length > 0 ? Math.min(focusIndex, cells.length - 1) : 0;
  const active =
    activeIndex !== null && activeIndex >= 0 && activeIndex < cells.length
      ? cells[activeIndex]
      : null;

  if (cells.length === 0) {
    return (
      <div
        className={cn(
          "flex h-6 items-center rounded-md bg-[var(--lk-fill)] px-2 text-caption text-[var(--lk-ink-3)]",
          className,
        )}
      >
        {emptyText ?? "—"}
      </div>
    );
  }

  const moveFocus = (nextIdx: number) => {
    setFocusIndex(nextIdx);
    setActiveIndex(nextIdx);
    cellRefs.current[nextIdx]?.focus();
  };

  return (
    <div className={cn("min-w-0", className)}>
      <div
        role="group"
        aria-label={ariaLabel}
        aria-describedby={active ? detailId : undefined}
        className="flex h-6 w-full items-stretch gap-[2px]"
        onMouseLeave={() => setActiveIndex(null)}
      >
        {cells.map((cell, index) => (
          <button
            key={cell.key}
            ref={(el) => {
              cellRefs.current[index] = el;
            }}
            type="button"
            data-state={cell.state}
            tabIndex={index === safeFocusIndex ? 0 : -1}
            aria-label={
              cell.detail ? `${cell.label} · ${cell.detail}` : cell.label
            }
            onMouseEnter={() => setActiveIndex(index)}
            onFocus={() => {
              setFocusIndex(index);
              setActiveIndex(index);
            }}
            onBlur={() =>
              setActiveIndex((prev) => (prev === index ? null : prev))
            }
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") {
                e.preventDefault();
                moveFocus((index + 1) % cells.length);
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                moveFocus((index - 1 + cells.length) % cells.length);
              } else if (e.key === "Home") {
                e.preventDefault();
                moveFocus(0);
              } else if (e.key === "End") {
                e.preventDefault();
                moveFocus(cells.length - 1);
              }
            }}
            className={cn(
              "lk-status-cell flex min-w-[2px] flex-1 items-end rounded-[2px] motion-safe:transition-opacity",
              cell.pulse && "motion-safe:animate-pulse",
              activeIndex !== null && activeIndex !== index && "opacity-80",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "lk-status-shape block w-full rounded-[2px]",
                STATE_FILL[cell.state],
                CELL_HEIGHT[cell.state],
              )}
            />
          </button>
        ))}
      </div>
      <div
        id={detailId}
        className="lk-num mt-1 min-h-[16px] truncate text-caption leading-4 text-[var(--lk-ink-3)]"
      >
        {active
          ? `${active.label}${active.detail ? ` · ${active.detail}` : ""}`
          : " "}
      </div>
    </div>
  );
}

export interface StatusLegendItem {
  state: ChannelHealthState;
  label: ReactNode;
}

/** 状态条的图例：每项一根小竖条（同色、同高低比例）加文字。三个版本的状态页共用 */
export function StatusLegend({
  items,
  ariaLabel,
  className,
}: {
  items: readonly StatusLegendItem[];
  ariaLabel: string;
  className?: string;
}) {
  return (
    <ul
      aria-label={ariaLabel}
      className={cn(
        "m-0 flex list-none flex-wrap items-center gap-x-3 gap-y-1 p-0 text-caption text-[var(--lk-ink-3)]",
        className,
      )}
    >
      {items.map((item) => (
        <li key={item.state} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            data-state={item.state}
            className="inline-flex h-3 w-1.5 shrink-0 items-end"
          >
            <span
              className={cn(
                "lk-status-shape block w-full rounded-[1px]",
                STATE_FILL[item.state],
                SWATCH_HEIGHT[item.state],
              )}
            />
          </span>
          {item.label}
        </li>
      ))}
    </ul>
  );
}
