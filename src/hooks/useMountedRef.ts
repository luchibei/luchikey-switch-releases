import { useEffect, useRef } from "react";

/**
 * Returns a ref that stays `true` while the component is mounted and resets to
 * `true` on React 18 StrictMode double-invocation, preventing stale `false`
 * after the simulated unmount/remount cycle.
 */
export function useMountedRef() {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  return mountedRef;
}
