import { useCallback, useEffect, useRef, useState } from "react";
import { relayAccountApi } from "@/lib/api/relayAccount";
import { KEY_TEST_IDLE, type KeyTestState } from "./keyTestModel";

/**
 * 一把或几把 Key 的「测试连接」：按 Key 的 ID 记结果（Key 在后端查、在后端用，界面拿不到也不需要 Key）。
 * 同一把 Key 正在测时再点不重复发；`reset()`（退出、换账号）之后，之前还没回来的结果不再写进来。
 */
export function useKeyTests(onError?: (error: unknown) => void) {
  const [states, setStates] = useState<ReadonlyMap<number, KeyTestState>>(
    () => new Map(),
  );
  const inFlight = useRef(new Set<number>());
  const generation = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const put = useCallback((id: number, state: KeyTestState | null) => {
    setStates((current) => {
      const next = new Map(current);
      if (state) next.set(id, state);
      else next.delete(id);
      return next;
    });
  }, []);

  const run = useCallback(
    async (id: number) => {
      if (inFlight.current.has(id)) return;
      const started = generation.current;
      inFlight.current.add(id);
      put(id, { phase: "running" });
      let outcome: KeyTestState;
      try {
        outcome = { phase: "done", result: await relayAccountApi.testKey(id) };
      } catch (error) {
        // Key 不通是正常的结果；走到这里是没测成（登录失效、Key 已删除……），照样显示在这一行
        if (mounted.current && generation.current === started) {
          onError?.(error);
        }
        outcome = { phase: "error", error };
      } finally {
        // reset() 之后旧的这次不能删掉新一轮同一把 Key 的占位
        if (generation.current === started) inFlight.current.delete(id);
      }
      if (mounted.current && generation.current === started) put(id, outcome);
    },
    [put, onError],
  );

  const dismiss = useCallback((id: number) => put(id, null), [put]);

  const reset = useCallback(() => {
    generation.current += 1;
    inFlight.current.clear();
    setStates(new Map());
  }, []);

  const stateOf = useCallback(
    (id: number): KeyTestState => states.get(id) ?? KEY_TEST_IDLE,
    [states],
  );

  return { stateOf, run, dismiss, reset };
}
