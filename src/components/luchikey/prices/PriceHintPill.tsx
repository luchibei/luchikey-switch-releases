import type { ReactNode } from "react";
import { HoverTip } from "@/components/ui/hover-tip";

/**
 * React 18 下 StatusPill 不转发 ref，包一层可聚焦的 span 让 HoverTip 正常挂载与读屏播报。
 */
export function PriceHintPill({
  hint,
  children,
}: {
  hint: string;
  children: ReactNode;
}) {
  return (
    <HoverTip content={hint}>
      <span
        tabIndex={0}
        className="inline-flex rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
      >
        {children}
      </span>
    </HoverTip>
  );
}
