import type { ComponentType } from "react";

/**
 * 套件里的图标：lucide 图标（`LucideIcon`），或任何收 `className` 的图标组件（如品牌图标）。
 * 尺寸由套件用 className 定，描边统一 1.75（kit.css 的 `.lk-icon`）。
 */
export type KitIcon = ComponentType<{ className?: string }>;

/** 圆形图标底的色调：前六种是粉彩底 + 深色图标；navy 是浅藏青；light 是白圆（放在有色底上） */
export type BadgeTone =
  | "blue"
  | "green"
  | "amber"
  | "purple"
  | "cyan"
  | "slate"
  | "navy"
  | "danger"
  | "light";

/** 圆形图标底的边长（px）：26 指标格、28 导航、32 快捷操作、36 / 40 列表、44 页头 */
export type BadgeSize = 26 | 28 | 32 | 36 | 40 | 44;

/** Key 卡面的颜色：按分组平台取（见 `keyToneForPlatform`） */
export type KeyTone = "claude" | "codex" | "gemini" | "default";

/** 状态药丸的语气 */
export type StatusTone = "ok" | "exhausted" | "warn" | "off" | "info" | "cyan";
