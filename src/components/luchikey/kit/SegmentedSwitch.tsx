import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Check, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { KitIconSlot } from "./KitIconSlot";
import type { KitIcon } from "./types";

interface ThumbRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  /** 没选中时显示在文字前；选中时换成对勾 */
  icon?: KitIcon;
  disabled?: boolean;
  /** 悬停提示（如不能选的原因） */
  title?: string;
  /** 读屏念的名字（要以看得见的文字开头），如把不能选的原因接在后面 */
  ariaLabel?: string;
}

export type SegmentedSize = "md" | "lg";

/**
 * navy：选中项是藏青胶囊（默认）；outline：选中项是凸起的白块 + 藏青内描边，
 * 用在挨着藏青主按钮的地方（奖池卡上的「单抽 / 3 连」旁边就是「抽奖」）
 */
export type SegmentedTone = "navy" | "outline";

export interface SegmentedSwitchProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  /** 当前选中的一项；null = 哪个都没选（如工具还没配置） */
  value: T | null;
  /** 点了没选中的一项时调用；点已选中的不调用 */
  onChange: (value: T) => void;
  /** 整组的名字（如工具名），读屏和测试按它找这一组 */
  ariaLabel: string;
  /** md：高 40；lg：高 44（工具卡上用）。按钮都是 36 高 */
  size?: SegmentedSize;
  /** 撑满父元素、各项等宽 */
  fullWidth?: boolean;
  /** 整组禁用（如切换进行中） */
  disabled?: boolean;
  /** 正在切到的那一项：显示转圈 */
  busyValue?: T | null;
  /** 默认 navy */
  tone?: SegmentedTone;
  className?: string;
}

const TRACK_CLASS: Record<SegmentedSize, string> = {
  md: "h-10 gap-0.5 p-0.5",
  lg: "h-11 gap-0.5 p-1",
};

const BUTTON_CLASS: Record<SegmentedSize, string> = {
  md: "px-3.5 text-body",
  lg: "px-4 text-body",
};

/**
 * 分段开关（中转站 / 官方……）：role="group" + 每项一个 aria-pressed 的按钮。
 * 选中项是藏青胶囊（或描边白块）+ 对勾，不只靠颜色区分。样式见 kit.css 的 `.lk-seg`。
 */
export function SegmentedSwitch<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = "md",
  fullWidth = false,
  disabled = false,
  busyValue = null,
  tone = "navy",
  className,
}: SegmentedSwitchProps<T>) {
  const groupRef = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<ThumbRect | null>(null);
  const [thumbReady, setThumbReady] = useState(false);

  useLayoutEffect(() => {
    const container = groupRef.current;
    if (!container) return;
    const measure = () => {
      const target = container.querySelector<HTMLButtonElement>(
        'button[aria-pressed="true"]',
      );
      const next =
        target && target.offsetWidth > 0 && target.offsetHeight > 0
          ? {
              x: target.offsetLeft,
              y: target.offsetTop,
              width: target.offsetWidth,
              height: target.offsetHeight,
            }
          : null;
      setThumb((prev) =>
        prev &&
        next &&
        prev.x === next.x &&
        prev.y === next.y &&
        prev.width === next.width &&
        prev.height === next.height
          ? prev
          : next,
      );
      if (!next) setThumbReady(false);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    for (const child of Array.from(container.children)) {
      if (child instanceof HTMLButtonElement) observer.observe(child);
    }
    return () => observer.disconnect();
  }, [value, options.length, size, fullWidth]);

  useEffect(() => {
    if (!thumb || thumbReady) return;
    const frame = requestAnimationFrame(() => setThumbReady(true));
    return () => cancelAnimationFrame(frame);
  }, [thumb, thumbReady]);

  const gridStyle: CSSProperties | undefined = fullWidth
    ? { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }
    : undefined;
  return (
    <div
      ref={groupRef}
      role="group"
      aria-label={ariaLabel}
      aria-busy={busyValue !== null || undefined}
      data-tone={tone}
      data-full-width={fullWidth ? "true" : undefined}
      data-disabled={disabled ? "" : undefined}
      data-lk-seg-thumb={thumb ? "on" : undefined}
      className={cn(
        "lk-seg min-w-0 rounded-full",
        fullWidth ? "grid w-full" : "inline-flex",
        TRACK_CLASS[size],
        className,
      )}
      style={gridStyle}
    >
      {thumb && (
        <div
          aria-hidden="true"
          data-lk-seg-thumb=""
          data-ready={thumbReady ? "true" : undefined}
          className="lk-seg-thumb"
          style={{
            width: thumb.width,
            height: thumb.height,
            transform: `translate3d(${thumb.x}px, ${thumb.y}px, 0)`,
          }}
        />
      )}
      {options.map((option) => (
        <SegmentButton
          key={option.value}
          option={option}
          selected={option.value === value}
          busy={option.value === busyValue}
          disabled={disabled || Boolean(option.disabled)}
          sizeClass={BUTTON_CLASS[size]}
          onSelect={onChange}
        />
      ))}
    </div>
  );
}

interface SegmentButtonProps<T extends string> {
  option: SegmentedOption<T>;
  selected: boolean;
  busy: boolean;
  disabled: boolean;
  sizeClass: string;
  onSelect: (value: T) => void;
}

function SegmentButton<T extends string>({
  option,
  selected,
  busy,
  disabled,
  sizeClass,
  onSelect,
}: SegmentButtonProps<T>) {
  const lead = busy ? (
    <Loader2
      aria-hidden="true"
      className="lk-icon h-3.5 w-3.5 shrink-0 motion-safe:animate-spin"
    />
  ) : selected ? (
    <Check
      aria-hidden="true"
      className="h-3.5 w-3.5 shrink-0"
      strokeWidth={2.25}
    />
  ) : option.icon ? (
    <KitIconSlot icon={option.icon} className="h-3.5 w-3.5" />
  ) : null;
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      title={option.title}
      aria-label={option.ariaLabel}
      onClick={() => {
        if (!selected) onSelect(option.value);
      }}
      className={cn(
        "inline-flex h-full min-w-0 items-center justify-center gap-1.5 rounded-full font-semibold",
        sizeClass,
      )}
    >
      {lead}
      <span className="truncate">{option.label}</span>
    </button>
  );
}
