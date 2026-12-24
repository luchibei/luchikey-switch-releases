import { useId } from "react";
import { Monitor } from "lucide-react";
import type { RelayAppId } from "@/config/edition";
import { cn } from "@/lib/utils";

/** 图形占白圆的比例（44 的圆里画 23） */
const GLYPH_RATIO = 0.52;
/** 小于等于这个边长时线条加粗一点，不然糊成一团 */
const SMALL_GLYPH = 16;

const CLAUDE_RAYS =
  "M12 12L21.5 12M12 12L17.3 6.7M12 12L12 2.8M12 12L6.3 6.3M12 12L2.5 12M12 12L7 17M12 12L12 21.2M12 12L17.7 17.7";
const GEMINI_STAR =
  "M12 2.5C12.6 7.4 16.6 11.4 21.5 12C16.6 12.6 12.6 16.6 12 21.5C11.4 16.6 7.4 12.6 2.5 12C7.4 11.4 11.4 7.4 12 2.5Z";
const CODEX_PETAL_ANGLES = [0, 60, 120] as const;

export interface ToolGlyphProps {
  app: RelayAppId;
  /** 边长（px），默认 22 */
  size?: number;
  className?: string;
}

/**
 * 三个工具的简化标志（照卡包效果图画的：Claude 的放射线、Codex 的三瓣、Gemini 的四角星），
 * 颜色取 --lk-mark-*，跟着主题变。只是装饰，aria-hidden。
 */
export function ToolGlyph({ app, size = 22, className }: ToolGlyphProps) {
  // 渐变要有页面里唯一的 id；useId 带冒号，放进 url(#…) 前去掉
  const gradientId = `lk-gem-${useId().replace(/:/g, "")}`;
  const small = size <= SMALL_GLYPH;
  const common = {
    "aria-hidden": true,
    focusable: false,
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    className: cn("shrink-0", className),
  } as const;

  if (app === "claude" || app === "claude-desktop") {
    return (
      <svg
        {...common}
        fill="none"
        stroke="currentColor"
        strokeWidth={small ? 2.6 : 2.5}
        strokeLinecap="round"
        style={{ color: "var(--lk-mark-claude)" }}
      >
        <path d={CLAUDE_RAYS} />
      </svg>
    );
  }
  if (app === "codex") {
    return (
      <svg
        {...common}
        fill="none"
        stroke="currentColor"
        strokeWidth={small ? 2 : 1.75}
        style={{ color: "var(--lk-mark-codex)" }}
      >
        {CODEX_PETAL_ANGLES.map((angle) => (
          <rect
            key={angle}
            x="8.6"
            y="3"
            width="6.8"
            height="18"
            rx="3.4"
            transform={angle ? `rotate(${angle} 12 12)` : undefined}
          />
        ))}
      </svg>
    );
  }
  return (
    <svg {...common}>
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop
            offset="0"
            style={{ stopColor: "var(--lk-mark-gemini-from)" }}
          />
          <stop offset="1" style={{ stopColor: "var(--lk-mark-gemini-to)" }} />
        </linearGradient>
      </defs>
      <path d={GEMINI_STAR} fill={`url(#${gradientId})`} />
    </svg>
  );
}

export interface ToolMarkProps {
  app: RelayAppId;
  /** 白圆的边长（px），默认 44 */
  size?: number;
  /** 图形的边长，默认约为白圆的一半 */
  glyphSize?: number;
  /** 一圈工具色的细描边（钱包栏「接入工具」那排圆钮、工具页页头） */
  ring?: boolean;
  /** 当前所在的工具页：藏青外圈 */
  current?: boolean;
  className?: string;
}

/** 白圆里的工具标志。装饰性（aria-hidden），名字由外面的按钮或文字给。样式见 kit.css 的 `.lk-toolmark`。 */
export function ToolMark({
  app,
  size = 44,
  glyphSize,
  ring = false,
  current = false,
  className,
}: ToolMarkProps) {
  const showDesktopBadge = app === "claude-desktop";
  const badgeSize = Math.max(12, Math.round(size * 0.38));
  const badgeIconSize = Math.max(8, Math.round(badgeSize * 0.62));
  return (
    <span
      aria-hidden="true"
      data-app={app}
      data-ring={ring ? "" : undefined}
      data-current={current ? "" : undefined}
      className={cn(
        "lk-toolmark relative inline-flex shrink-0 items-center justify-center rounded-full",
        className,
      )}
      style={{ width: size, height: size }}
    >
      <ToolGlyph app={app} size={glyphSize ?? Math.round(size * GLYPH_RATIO)} />
      {showDesktopBadge && (
        <span
          aria-hidden="true"
          className="absolute -bottom-0.5 -right-0.5 inline-flex items-center justify-center rounded-full bg-[var(--lk-mark-surface)] text-[var(--lk-mark-claude)] ring-1 ring-[var(--lk-mark-ring,var(--lk-line))]"
          style={{ width: badgeSize, height: badgeSize }}
        >
          <Monitor
            aria-hidden="true"
            style={{ width: badgeIconSize, height: badgeIconSize }}
            strokeWidth={2.25}
          />
        </span>
      )}
    </span>
  );
}
