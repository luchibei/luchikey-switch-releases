import { useId, useRef, useState } from "react";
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

const CELL_COLORS: Record<ChannelHealthState, string> = {
  ok: "bg-[var(--lk-status-ok-dot)]",
  degraded: "bg-[var(--lk-status-warn-dot)]",
  down: "bg-[var(--lk-status-exhausted-dot)]",
  unknown: "bg-[var(--lk-status-off-dot)] opacity-45",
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
          "flex h-6 items-center rounded-md bg-[var(--lk-fill)] px-2 text-[11px] text-[var(--lk-ink-3)]",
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
              "lk-status-cell min-w-[2px] flex-1 rounded-[2px] motion-safe:transition-opacity",
              CELL_COLORS[cell.state],
              cell.pulse && "motion-safe:animate-pulse",
              activeIndex !== null && activeIndex !== index && "opacity-65",
            )}
          />
        ))}
      </div>
      <div
        id={detailId}
        className="lk-num mt-1 min-h-[16px] truncate text-[11px] leading-4 text-[var(--lk-ink-3)]"
      >
        {active
          ? `${active.label}${active.detail ? ` · ${active.detail}` : ""}`
          : "\u00a0"}
      </div>
    </div>
  );
}
