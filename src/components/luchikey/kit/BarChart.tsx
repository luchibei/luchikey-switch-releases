import { useId, useState, type KeyboardEvent } from "react";
import { niceScale } from "@/lib/luchikey/spendWeek";
import { cn } from "@/lib/utils";

export interface BarPoint {
  key: string;
  /** 横轴上的字（点太多时只写其中几个） */
  label: string;
  /** 详情行里的完整写法（如「11月28日」）；不给时用 label */
  detailLabel?: string;
  value: number;
}

export interface BarChartProps {
  points: readonly BarPoint[];
  /** 详情行里的数怎么写 */
  formatValue: (value: number) => string;
  /** 纵轴刻度怎么写（要短：去掉多余的 0）；不给时用 formatValue */
  formatTick?: (value: number) => string;
  /** 数的是次数、tokens 这种整数：刻度不出现 0.5 */
  integer?: boolean;
  /** 读屏读的一句话（整张图一个 img） */
  ariaLabel: string;
  /** 最后一根用深色（「今天」） */
  highlightLast?: boolean;
  className?: string;
}

/** 有值但少得画不出来的那根也留一条细线 */
const MIN_BAR_PX = 2;
/** 横轴最多写几个日期 */
const MAX_LABELS = 8;
/** 图的格子：左边留刻度（62px，容纳较大金额与千分位），底下留横轴的字 */
const PLOT_BOX = "absolute bottom-6 end-0 start-[62px] top-2";
/** 刻度和横轴的字：最小的字体角色（随「界面密度」变），text-badge 自带 500，这里保持常规字重 */
const AXIS_TEXT = "text-badge font-normal text-[var(--lk-ink-3)]";

/** 整数的刻度：中间那条也是整数（niceScale 是按金额设计的，1 次请求会出现 0.5） */
function integerScale(max: number) {
  const nice = niceScale(Math.max(max, 2));
  const step = Math.max(1, Math.ceil(nice.ticks[1] ?? 1));
  return { top: step * 2, ticks: [0, step, step * 2] };
}

/** 只写其中几个横轴标签：均匀挑，最后一个一定写 */
function labelVisible(index: number, count: number): boolean {
  if (count <= MAX_LABELS) return true;
  const every = Math.ceil(count / MAX_LABELS);
  return (
    index === count - 1 ||
    (index % every === 0 && count - 1 - index >= every / 2)
  );
}

/** 方向键、Home、End 要去的那一根；不是这几个键时 null。还没选中时 → 从第一根、← 从最后一根开始 */
function keyTarget(
  key: string,
  current: number | null,
  count: number,
): number | null {
  const clamp = (index: number) => Math.min(count - 1, Math.max(0, index));
  switch (key) {
    case "ArrowRight":
      return clamp(current === null ? 0 : current + 1);
    case "ArrowLeft":
      return clamp(current === null ? count - 1 : current - 1);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/**
 * 柱状图（CSS 画，和首页「近 7 天花费」一个样子）：浅蓝柱子、三条横线、左边刻度。
 * 柱子多时变细、横轴只写几个标签。可以聚焦：悬停或左右键逐根移动、Home/End 跳到首尾，
 * 下方详情行写出这一根的日期和数值（aria-live，读屏跟着念）；读屏另有 `ariaLabel` 那一句总览。
 */
export function BarChart({
  points,
  formatValue,
  formatTick = formatValue,
  integer = false,
  ariaLabel,
  highlightLast = false,
  className,
}: BarChartProps) {
  const detailId = useId();
  const [active, setActive] = useState<number | null>(null);
  const count = points.length;
  const shown = active !== null && active < count ? active : null;
  const shownPoint = shown !== null ? points[shown] : null;
  const max = Math.max(0, ...points.map((point) => point.value));
  const scale = integer ? integerScale(max) : niceScale(max);
  const gapClass = count > 90 ? "gap-0" : count > 40 ? "gap-px" : "gap-1";
  const percent = (value: number) =>
    `${scale.top > 0 ? (value / scale.top) * 100 : 0}%`;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (count === 0) return;
    const next = keyTarget(e.key, shown, count);
    if (next === null) return;
    e.preventDefault();
    setActive(next);
  };

  return (
    <div className={cn("min-w-0", className)}>
      <div
        role="img"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-describedby={detailId}
        onKeyDown={onKeyDown}
        onMouseLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        className="relative min-h-[150px] rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
      >
        <div aria-hidden="true" className={PLOT_BOX}>
          {scale.ticks.map((tick, index) => (
            <span
              key={tick}
              className={cn(
                "lk-chart-line absolute inset-x-0 h-px",
                index === 0
                  ? "bg-[var(--lk-chart-axis)]"
                  : "bg-[var(--lk-chart-grid)]",
              )}
              style={{ bottom: percent(tick) }}
            />
          ))}
        </div>
        <div
          aria-hidden="true"
          className="absolute bottom-6 start-0 top-2 w-[56px]"
        >
          {scale.ticks.map((tick) => (
            <span
              key={tick}
              // 行高写在字号后面：tailwind-merge 遇到后出现的字号类会去掉前面的行高类
              className={cn(
                AXIS_TEXT,
                "lk-num absolute end-0 translate-y-1/2 whitespace-nowrap leading-[14px]",
              )}
              style={{ bottom: percent(tick) }}
            >
              {formatTick(tick)}
            </span>
          ))}
        </div>
        <div
          aria-hidden="true"
          className={cn(PLOT_BOX, "flex items-stretch", gapClass)}
        >
          {points.map((point, index) => {
            const last = highlightLast && index === count - 1;
            return (
              <div
                key={point.key}
                data-testid="lk-bar-column"
                onMouseEnter={() => setActive(index)}
                className="flex min-w-0 flex-1 flex-col items-center justify-end"
              >
                <span
                  data-highlight={last || undefined}
                  data-active={index === shown || undefined}
                  className={cn(
                    "lk-chart-bar w-full max-w-[26px] shrink-0 rounded-t-[3px]",
                    last
                      ? "bg-[var(--lk-chart-today)]"
                      : "bg-[var(--lk-chart-past)]",
                    // 当前这一根描一圈链接蓝（不用「今天」的深色：那是 highlightLast 的意思）
                    index === shown &&
                      "outline outline-2 outline-offset-1 outline-[var(--lk-link)]",
                  )}
                  style={{
                    height: percent(point.value),
                    minHeight: point.value > 0 ? MIN_BAR_PX : 0,
                  }}
                />
              </div>
            );
          })}
        </div>
        <div
          aria-hidden="true"
          className="absolute bottom-0 end-0 start-[62px] flex h-[18px]"
        >
          {points.map((point, index) => (
            <span
              key={point.key}
              className={cn(
                AXIS_TEXT,
                "min-w-0 flex-1 overflow-visible whitespace-nowrap leading-[18px]",
                count > MAX_LABELS && index === 0
                  ? "text-start"
                  : count > MAX_LABELS && index === count - 1
                    ? "text-end"
                    : "text-center",
              )}
            >
              {labelVisible(index, count) ? point.label : ""}
            </span>
          ))}
        </div>
      </div>
      {/* 方向键移动时焦点不动：aria-live 让读屏念出这一根（空闲时只有一个空格，不会误报） */}
      <div
        id={detailId}
        aria-live="polite"
        aria-atomic="true"
        className="lk-num mt-1 min-h-[16px] truncate text-caption leading-4 text-[var(--lk-ink-3)]"
      >
        {shownPoint
          ? `${shownPoint.detailLabel ?? shownPoint.label} · ${formatValue(shownPoint.value)}`
          : " "}
      </div>
    </div>
  );
}
