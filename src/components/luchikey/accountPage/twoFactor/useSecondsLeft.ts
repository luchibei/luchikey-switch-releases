import { useEffect, useRef, useState } from "react";

/**
 * 离 `deadline`（`Date.now()` 的毫秒数）还有几秒：向上取整，到了是 0。只在显示的数字要变的那一刻
 * 醒一次（不按固定的一秒走，免得比截止时间晚将近一秒才变；并钳位最小间隔避免 1ms 空转）；
 * 倒计时单调递减，组件卸载时定时器跟着停。
 */
export function useSecondsLeft(deadline: number): number {
  const [now, setNow] = useState(() => Date.now());
  const maxNowRef = useRef(now);
  const currentNow = Math.max(maxNowRef.current, now);
  maxNowRef.current = currentNow;
  const left = deadline - currentNow;

  useEffect(() => {
    const t = Math.max(maxNowRef.current, Date.now());
    maxNowRef.current = t;
    setNow(t);
  }, [deadline]);

  useEffect(() => {
    if (left <= 0) return;
    const remainder = left % 1000;
    const delay = Math.max(25, Math.min(1000, remainder || 1000));
    const timer = setTimeout(() => {
      const next = Math.max(maxNowRef.current, Date.now());
      maxNowRef.current = next;
      setNow(next);
    }, delay);
    return () => clearTimeout(timer);
  }, [deadline, left]);

  return Math.max(0, Math.ceil(left / 1000));
}
