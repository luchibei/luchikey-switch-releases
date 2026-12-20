import { useEffect, useState } from "react";

/** 每 30 秒刷新一次「x 分钟前」和重置倒计时；窗口隐藏时跳过 tick，回到前台时立即补刷并重启周期 */
export function useNow(active: boolean): number {
  const isActive = Boolean(active);
  const [tick, setTick] = useState(() => ({
    active: isActive,
    now: Date.now(),
  }));
  let now = tick.now;
  if (tick.active !== isActive) {
    now = Date.now();
    setTick({ active: isActive, now });
  }
  useEffect(() => {
    if (!isActive) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const startTimer = () => {
      if (timer !== null) clearInterval(timer);
      timer = setInterval(() => {
        if (typeof document === "undefined" || !document.hidden) {
          setTick({ active: true, now: Date.now() });
        }
      }, 30_000);
    };
    const onVisibilityChange = () => {
      if (!document.hidden) {
        setTick({ active: true, now: Date.now() });
        startTimer();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    startTimer();
    return () => {
      if (timer !== null) clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [isActive]);
  return isActive ? now : Date.now();
}
