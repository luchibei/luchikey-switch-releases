/**
 * 作品正文的并发闸：最多几个同时拉（和网页的 MAX_CONCURRENT_BODIES 一样是 4）。一个作品的
 * 回应最大约 12 MiB（2 MiB 原文经 JSON 转义），同屏几十张卡一起拉会占满内存和带宽。
 *
 * 放出一个名额时直接交给排队最久的那个，不先减计数：不然新来的会插队，同时跑的超过上限。
 * 排队时查询被取消（离开页面、对话框关了）就退出队列，不占名额。
 */
export interface ConcurrencyGate {
  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  /** 正在跑的个数（测试用） */
  active(): number;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

export function createConcurrencyGate(limit: number): ConcurrencyGate {
  let running = 0;
  let waiting: ReadonlyArray<() => void> = [];

  const release = () => {
    const [next, ...rest] = waiting;
    if (next) {
      waiting = rest;
      next();
    } else {
      running -= 1;
    }
  };

  const acquire = (signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    if (running < limit) {
      running += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        waiting = waiting.filter((entry) => entry !== grant);
        reject(abortReason(signal as AbortSignal));
      };
      const grant = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      waiting = [...waiting, grant];
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  };

  return {
    async run(task, signal) {
      await acquire(signal);
      try {
        return await task();
      } finally {
        release();
      }
    },
    active: () => running,
  };
}

/** 作品正文共用的一个闸 */
export const pelicanBodyGate = createConcurrencyGate(4);
