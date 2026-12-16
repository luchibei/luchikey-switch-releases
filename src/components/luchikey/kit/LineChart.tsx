import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from "react";
import { cn } from "@/lib/utils";

export interface LinePoint {
  key: string;
  /** 完整的时间（sr-only 表格用） */
  label: string;
  /** 横轴上的短时间（「10:05」「12/03」）；不给时用 label */
  axisLabel?: string;
  /** null = 这一段没有数据（断线，不画成 0） */
  value: number | null;
}

export interface LineChartProps {
  points: readonly LinePoint[];
  /** 纵轴顶端的值（底端是 0） */
  yMax: number;
  /** 纵轴刻度（含 0），从小到大 */
  ticks: readonly number[];
  formatTick: (value: number) => string;
  /** 详情行：当前点的一句话（「12/03 10:05 · 错误率 0.4% · …」） */
  describe: (index: number) => string;
  /** 读屏读的一句话 */
  ariaLabel: string;
  /** 这个下标之前的区域涂灰（历史数据还没补齐），悬停提示 `shadeLabel` */
  shadeBefore?: number;
  shadeLabel?: string;
  /** sr-only 表格：表头两列和标题 */
  table?: {
    caption: string;
    timeHeader: string;
    valueHeader: string;
    format: (value: number | null) => string;
  };
  className?: string;
}

// ── 图的各层（同一文件里的小组件） ─────────────────────────────────────────

/** 折线图的尺寸：高 180，左边留刻度，底下留横轴的字 */
const HEIGHT = 180;
const PAD = { top: 10, right: 12, bottom: 22, left: 58 } as const;
/** 横轴最多写几个时间 */
const MAX_X_LABELS = 6;
/** 点不多时每个点都画个小圆，稀疏的数据也看得清 */
const MARKERS_UP_TO = 31;

interface ChartGeometry {
  width: number;
  plotW: number;
  plotH: number;
  count: number;
  x: (index: number) => number;
  y: (value: number) => number;
}

/** 连续有值的几段（每段是下标数组）；只有一个点的段画圆点 */
export function lineSegments(points: readonly LinePoint[]): number[][] {
  return points.reduce<number[][]>((acc, point, index) => {
    if (point.value === null || !Number.isFinite(point.value)) return acc;
    const last = acc[acc.length - 1];
    const continues = last && last[last.length - 1] === index - 1;
    return continues
      ? [...acc.slice(0, -1), [...last, index]]
      : [...acc, [index]];
  }, []);
}

function xLabelVisible(index: number, count: number): boolean {
  if (count <= MAX_X_LABELS) return true;
  const every = Math.ceil(count / MAX_X_LABELS);
  return (
    index === count - 1 ||
    (index % every === 0 && count - 1 - index >= every / 2)
  );
}

function xAnchor(index: number, count: number): "start" | "end" | "middle" {
  if (count > 1 && index === 0) return "start";
  if (count > 1 && index === count - 1) return "end";
  return "middle";
}

// 刻度用最小的字体角色（随「界面密度」变）；text-badge 自带 500，这里保持常规字重
const TEXT_CLASS = "lk-num fill-[var(--lk-ink-3)] text-badge font-normal";

/** 回填区涂灰、横线和纵轴刻度、横轴时间 */
function ChartAxes({
  geom,
  points,
  ticks,
  formatTick,
  shadeBefore,
  shadeLabel,
}: {
  geom: ChartGeometry;
  points: readonly LinePoint[];
  ticks: readonly number[];
  formatTick: (value: number) => string;
  shadeBefore?: number;
  shadeLabel?: string;
}) {
  const { x, y, plotW, plotH, count } = geom;
  const shadeEnd =
    shadeBefore !== undefined && shadeBefore > 0 && count > 1
      ? x(Math.min(shadeBefore, count - 1))
      : null;
  return (
    <>
      {shadeEnd !== null && (
        <rect
          data-testid="lk-line-shade"
          x={PAD.left}
          y={PAD.top}
          width={Math.max(0, shadeEnd - PAD.left)}
          height={plotH}
          className="fill-[var(--lk-fill)]"
        >
          {shadeLabel && <title>{shadeLabel}</title>}
        </rect>
      )}
      {ticks.map((tick, i) => (
        <g key={tick}>
          <line
            x1={PAD.left}
            x2={PAD.left + plotW}
            y1={y(tick)}
            y2={y(tick)}
            className={
              i === 0
                ? "stroke-[var(--lk-chart-axis)]"
                : "stroke-[var(--lk-chart-grid)]"
            }
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
          <text
            x={PAD.left - 6}
            y={y(tick)}
            textAnchor="end"
            dominantBaseline="middle"
            className={TEXT_CLASS}
          >
            {formatTick(tick)}
          </text>
        </g>
      ))}
      {points.map((point, i) =>
        xLabelVisible(i, count) ? (
          <text
            key={point.key}
            x={x(i)}
            y={HEIGHT - 6}
            textAnchor={xAnchor(i, count)}
            className={TEXT_CLASS}
          >
            {point.axisLabel ?? point.label}
          </text>
        ) : null,
      )}
    </>
  );
}

/** 折线（按有值的段断开）、孤立点、稀疏时的小圆点、当前点的竖线 */
function ChartSeries({
  geom,
  points,
  activeIndex,
}: {
  geom: ChartGeometry;
  points: readonly LinePoint[];
  activeIndex: number | null;
}) {
  const { x, y, plotH, count } = geom;
  const at = (i: number) => ({ cx: x(i), cy: y(points[i].value ?? 0) });
  return (
    <>
      {lineSegments(points).map((seg) =>
        seg.length === 1 ? (
          <circle
            key={`dot-${seg[0]}`}
            data-testid="lk-line-dot"
            {...at(seg[0])}
            r={3}
            className="fill-[var(--lk-chart-past)]"
          />
        ) : (
          <g key={`seg-${seg[0]}`}>
            <path
              data-testid="lk-line-segment"
              d={seg
                .map((i, n) => {
                  const p = at(i);
                  return `${n === 0 ? "M" : "L"}${p.cx.toFixed(1)} ${p.cy.toFixed(1)}`;
                })
                .join(" ")}
              fill="none"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              className="stroke-[var(--lk-chart-past)]"
            />
            {count <= MARKERS_UP_TO &&
              seg.map((i) => (
                <circle
                  key={i}
                  {...at(i)}
                  r={2}
                  className="fill-[var(--lk-chart-past)]"
                />
              ))}
          </g>
        ),
      )}
      {activeIndex !== null && (
        <line
          x1={x(activeIndex)}
          x2={x(activeIndex)}
          y1={PAD.top}
          y2={PAD.top + plotH}
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
          className="stroke-[var(--lk-chart-today)]"
        />
      )}
    </>
  );
}

/** 读屏用的数值表（视觉上隐藏） */
function ChartTable({
  points,
  table,
}: {
  points: readonly LinePoint[];
  table: NonNullable<LineChartProps["table"]>;
}) {
  return (
    <table className="sr-only">
      <caption>{table.caption}</caption>
      <thead>
        <tr>
          <th scope="col">{table.timeHeader}</th>
          <th scope="col">{table.valueHeader}</th>
        </tr>
      </thead>
      <tbody>
        {points.map((point) => (
          <tr key={point.key}>
            <td>{point.label}</td>
            <td>{table.format(point.value)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const DEFAULT_WIDTH = 600;

function useWidth(ref: RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const next = Math.round(entries[0]?.contentRect.width ?? 0);
      if (next > 0) setWidth(next);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/**
 * 折线图（纯 SVG，风格同 BarChart）：一条线、三条横线、左边刻度。没有数据的点断开，
 * 孤立的点画圆点。可以聚焦：悬停或左右键逐点移动、Home/End 跳到首尾，下方详情行跟着变。
 */
export function LineChart({
  points,
  yMax,
  ticks,
  formatTick,
  describe,
  ariaLabel,
  shadeBefore,
  shadeLabel,
  table,
  className,
}: LineChartProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const width = useWidth(boxRef);
  const detailId = useId();
  const [active, setActive] = useState<number | null>(null);
  const count = points.length;
  const plotW = Math.max(1, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const top = yMax > 0 ? yMax : 1;
  const x = (i: number) =>
    PAD.left + (count <= 1 ? plotW / 2 : (i / (count - 1)) * plotW);
  const y = (v: number) =>
    PAD.top + plotH - (Math.min(Math.max(v, 0), top) / top) * plotH;
  const shownIndex = active !== null && active < count ? active : null;

  const move = (next: number) =>
    setActive(Math.min(count - 1, Math.max(0, next)));
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (count === 0) return;
    const current = shownIndex ?? count - 1;
    const handlers: Record<string, () => void> = {
      ArrowRight: () => move(shownIndex === null ? 0 : current + 1),
      ArrowLeft: () => move(shownIndex === null ? count - 1 : current - 1),
      Home: () => move(0),
      End: () => move(count - 1),
    };
    const handler = handlers[e.key];
    if (!handler) return;
    e.preventDefault();
    handler();
  };
  const onMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || count === 0) return;
    const ratio = ((e.clientX - rect.left) / rect.width) * width;
    const index =
      count <= 1 ? 0 : Math.round(((ratio - PAD.left) / plotW) * (count - 1));
    move(index);
  };

  const geom: ChartGeometry = { width, plotW, plotH, count, x, y };
  return (
    <div className={cn("min-w-0", className)}>
      <div
        ref={boxRef}
        role="img"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-describedby={detailId}
        onKeyDown={onKeyDown}
        onMouseMove={onMouseMove}
        onMouseLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        className="relative rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
      >
        <svg
          aria-hidden="true"
          width="100%"
          height={HEIGHT}
          viewBox={`0 0 ${width} ${HEIGHT}`}
          preserveAspectRatio="none"
          className="block overflow-visible"
        >
          <ChartAxes
            geom={geom}
            points={points}
            ticks={ticks}
            formatTick={formatTick}
            shadeBefore={shadeBefore}
            shadeLabel={shadeLabel}
          />
          <ChartSeries geom={geom} points={points} activeIndex={shownIndex} />
        </svg>
      </div>
      {/* 方向键移动时焦点不动：aria-live 让读屏念出新的一点（空闲时只有一个空格，不会误报） */}
      <div
        id={detailId}
        aria-live="polite"
        aria-atomic="true"
        className="lk-num mt-1 min-h-[16px] truncate text-caption leading-4 text-[var(--lk-ink-3)]"
      >
        {shownIndex !== null ? describe(shownIndex) : " "}
      </div>
      {table && <ChartTable points={points} table={table} />}
    </div>
  );
}
