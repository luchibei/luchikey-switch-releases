import type { ReactNode } from "react";
import { LazyMotion, MotionConfig, domAnimation } from "framer-motion";

/**
 * 懒加载动画作用域：仅按需载入 `domAnimation` 子集（`strict` 模式下强制使用 `m.*` 防止意外引入完整 `motion.*`），
 * 并遵从系统「减少动态效果」设置。
 */
export function MotionScope({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
    </LazyMotion>
  );
}
