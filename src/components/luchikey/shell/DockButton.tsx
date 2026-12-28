import { useId, type ComponentType, type ReactNode } from "react";
import { Layers, Route } from "lucide-react";
import { HoverTip } from "@/components/ui/hover-tip";
import type { RelayAppId } from "@/config/edition";
import { cn } from "@/lib/utils";
import { useShellRail } from "./rail";

/** 圆钮右上角的小标记：要处理（红）、路由 / 聚合模式、有更新（圆点） */
export type DockMarker = "alert" | "route" | "stack" | "update";

/**
 * 圆钮的描边和图标色（shell.css）：其他工具 app、官方账号 auth、更多工具 apps；
 * 中转站的三个工具给 relayApp，按工具取色（kit.css）。
 */
export type DockKind = "app" | "auth" | "apps";

// strokeWidth 和 lucide 的一样是 number | string，lucide 的图标才能直接放进来
type MarkerIcon = ComponentType<{
  className?: string;
  strokeWidth?: number | string;
}>;

/** 「!」：比 lucide 的感叹号粗，缩到 8px 也看得清（同上游侧栏） */
function AlertGlyph({
  className,
  strokeWidth,
}: {
  className?: string;
  strokeWidth?: number | string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      className={className}
    >
      <path d="M12 4v10" />
      <path d="M12 20h.01" />
    </svg>
  );
}

const MARKER_STYLE: Record<
  Exclude<DockMarker, "update">,
  { className: string; icon: MarkerIcon; strokeWidth: number }
> = {
  alert: {
    className: "bg-danger text-action-fg",
    icon: AlertGlyph,
    strokeWidth: 3.5,
  },
  route: {
    className: "bg-route-solid text-route-on",
    icon: Route,
    strokeWidth: 3,
  },
  stack: {
    className: "bg-stack-solid text-stack-on",
    icon: Layers,
    strokeWidth: 3,
  },
};

function DockMarkerBadge({ marker }: { marker: DockMarker }) {
  if (marker === "update") {
    return (
      <span
        aria-hidden="true"
        className="absolute -end-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-[color:var(--lk-window)] bg-fg-1"
      />
    );
  }
  const { className, icon: Icon, strokeWidth } = MARKER_STYLE[marker];
  return (
    <span
      aria-hidden="true"
      className={cn(
        "absolute -end-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border-2 border-[color:var(--lk-window)]",
        className,
      )}
    >
      <Icon className="h-2 w-2" strokeWidth={strokeWidth} />
    </span>
  );
}

export interface DockButtonProps {
  /** 全名（读屏名字、悬停提示），如「Claude Code」 */
  label: string;
  /** 圆钮下面的短名，如「Claude」 */
  shortLabel: string;
  current: boolean;
  onClick: () => void;
  kind: DockKind;
  /** 中转站支持的工具：圆钮按工具取描边色 */
  relayApp?: RelayAppId;
  marker?: DockMarker;
  /** 状态说明（「路由」「需要处理」「有可用更新」）：读屏作为描述读出，悬停提示跟在全名后面 */
  hint?: string;
  /** 圆钮里的图形 */
  children: ReactNode;
}

/**
 * 「接入工具」那排的圆钮：白圆 + 工具标志，下面一行短名；当前所在的工具页是藏青外圈 + 粗体名字。
 * 图标轨里不写短名，全名在右边的悬停提示里。
 */
export function DockButton({
  label,
  shortLabel,
  current,
  onClick,
  kind,
  relayApp,
  marker,
  hint,
  children,
}: DockButtonProps) {
  const hintId = useId();
  const rail = useShellRail();
  return (
    <HoverTip
      content={hint ? `${label} · ${hint}` : label}
      side={rail ? "right" : "top"}
      disableHoverableContent
    >
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        aria-current={current ? "page" : undefined}
        aria-describedby={hint ? hintId : undefined}
        className="group flex w-full min-w-0 flex-col items-center gap-1.5 rounded-[14px] motion-safe:transition-transform motion-safe:[transition-duration:var(--lk-dur-fast)] motion-safe:[transition-timing-function:var(--lk-ease-out)] motion-safe:active:scale-[0.97]"
      >
        <span className="relative flex">
          <span
            data-app={relayApp}
            data-kind={relayApp ? undefined : kind}
            data-ring=""
            data-current={current ? "" : undefined}
            className="lk-toolmark flex h-[var(--lk-pane-dock,44px)] w-[var(--lk-pane-dock,44px)] items-center justify-center rounded-full motion-safe:transition-transform motion-safe:group-hover:-translate-y-px"
          >
            {children}
          </span>
          {marker && <DockMarkerBadge marker={marker} />}
        </span>
        {!rail && (
          <span
            className={cn(
              "max-w-full truncate text-[11.5px] leading-[14px]",
              current
                ? "font-extrabold text-[var(--lk-ink-1)]"
                : "font-semibold text-[var(--lk-ink-icon)] group-hover:text-[var(--lk-ink-1)]",
            )}
          >
            {shortLabel}
          </span>
        )}
        {hint && (
          <span id={hintId} className="sr-only">
            {hint}
          </span>
        )}
      </button>
    </HoverTip>
  );
}
