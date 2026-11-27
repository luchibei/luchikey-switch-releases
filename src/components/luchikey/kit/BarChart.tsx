import { niceScale } from "@/lib/luchikey/spendWeek";
import { cn } from "@/lib/utils";

export interface BarPoint {
  key: string;
  /** 横轴上的字（点太多时只写其中几个） */
  label: string;
  value: number;
}

export interface BarChartProps {
  points: readonly BarPoint[];
  /** 悬停提示里的数怎么写 */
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

/**
 * 柱状图（CSS 画，和首页「近 7 天花费」一个样子）：浅蓝柱子、三条横线、左边刻度。
 * 柱子多时变细、横轴只写几个标签；读屏只读 `ariaLabel` 那一句。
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
  const max = Math.max(0, ...points.map((point) => point.value));
  const scale = integer ? integerScale(max) : niceScale(max);
  const gapClass =
    points.length > 90 ? "gap-0" : points.length > 40 ? "gap-px" : "gap-1";

  return (
    <div
      role="img"
      aria-label={ariaLabel}
      className={cn("relative min-h-[150px]", className)}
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
            style={{
              bottom: `${scale.top > 0 ? (tick / scale.top) * 100 : 0}%`,
            }}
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
            className="lk-num absolute end-0 translate-y-1/2 whitespace-nowrap text-[11px] leading-[14px] text-[var(--lk-ink-3)]"
            style={{
              bottom: `${scale.top > 0 ? (tick / scale.top) * 100 : 0}%`,
            }}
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
          const last = highlightLast && index === points.length - 1;
          return (
            <div
              key={point.key}
              title={`${point.label} · ${formatValue(point.value)}`}
              className="group flex min-w-0 flex-1 flex-col items-center justify-end transition-opacity hover:opacity-80"
            >
              <span
                data-highlight={last || undefined}
                className={cn(
                  "lk-chart-bar w-full max-w-[26px] shrink-0 rounded-t-[3px]",
                  last
                    ? "bg-[var(--lk-chart-today)]"
                    : "bg-[var(--lk-chart-past)]",
                )}
                style={{
                  height: `${scale.top > 0 ? (point.value / scale.top) * 100 : 0}%`,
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
              "min-w-0 flex-1 overflow-visible whitespace-nowrap text-[11px] leading-[18px] text-[var(--lk-ink-3)]",
              points.length > MAX_LABELS && index === 0
                ? "text-start"
                : points.length > MAX_LABELS && index === points.length - 1
                  ? "text-end"
                  : "text-center",
            )}
          >
            {labelVisible(index, points.length) ? point.label : ""}
          </span>
        ))}
      </div>
    </div>
  );
}
