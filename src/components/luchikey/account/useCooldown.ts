import { useCallback, useEffect, useState } from "react";

/**
 * 「发送验证码」后的倒计时：`start(60)` 之后 `remaining` 每秒减一，到 0 停。
 * 组件卸载时自己停（不在后台跑）。
 */
export function useCooldown(): {
  remaining: number;
  start: (seconds: number) => void;
  reset: () => void;
} {
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (until <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), 1000 - (now % 1000));
    return () => clearTimeout(timer);
  }, [until, now]);

  const start = useCallback((seconds: number) => {
    const current = Date.now();
    setNow(current);
    setUntil(current + Math.max(0, seconds) * 1000);
  }, []);

  const reset = useCallback(() => setUntil(0), []);

  return {
    remaining: Math.max(0, Math.ceil((until - now) / 1000)),
    start,
    reset,
  };
}
