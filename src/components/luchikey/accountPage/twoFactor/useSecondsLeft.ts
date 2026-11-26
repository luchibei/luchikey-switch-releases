import { useEffect, useState } from "react";

/**
 * 离 `deadline`（`Date.now()` 的毫秒数）还有几秒：向上取整，到了是 0。只在显示的数字要变的那一刻
 * 醒一次（不按固定的一秒走，免得比截止时间晚将近一秒才变）；组件卸载时定时器跟着停。
 */
export function useSecondsLeft(deadline: number): number {
  const [now, setNow] = useState(() => Date.now());
  const left = deadline - now;

  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), left % 1000 || 1000);
    return () => clearTimeout(timer);
  }, [left]);

  return Math.max(0, Math.ceil(left / 1000));
}
