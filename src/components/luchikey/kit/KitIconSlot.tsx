import { cn } from "@/lib/utils";
import type { KitIcon } from "./types";

interface KitIconSlotProps {
  icon: KitIcon;
  /** 图标尺寸类，如 `h-4 w-4` */
  className?: string;
}

/**
 * 套件内部用：装饰性图标。外面包一层 aria-hidden 的 span —— lucide 图标自己会带 aria-hidden，
 * 品牌图标不一定。
 */
export function KitIconSlot({ icon: Icon, className }: KitIconSlotProps) {
  return (
    <span aria-hidden="true" className="inline-flex shrink-0">
      <Icon className={cn("lk-icon", className)} />
    </span>
  );
}
