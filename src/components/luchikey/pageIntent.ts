/**
 * 「到某一页去做某件事」的一次性请求（钱包栏的快捷操作用）：比如在 Key 页弹出新建对话框、
 * 把光标放进钱包页的兑换码框。
 *
 * - 目标页还没挂载：记下请求，页面挂载时读取并清掉（take）；
 * - 目标页已经开着（在这一页上再点快捷操作，页面不会重新挂载）：通知订阅的页面马上读取。
 *   只记标志不通知的话，这次请求会一直留到下次进这一页才生效。
 * - 请求几秒后作废：跳转被拦下（比如编辑没保存时点了「留下」）的话，不能等用户过一阵自己
 *   打开这一页时才突然弹出对话框。
 */
type IntentListener = () => void;

/** 请求发出后多久内页面读到才算数 */
const INTENT_TTL_MS = 5000;

export interface PageIntent {
  /** 发出请求：记下来，并通知开着的页面 */
  request(): void;
  /** 页面读取请求：有（而且是几秒内发出的）就返回 true；读过就清掉 */
  take(): boolean;
  /** 退出或换账号时清掉还没消费的跳转请求 */
  clear(): void;
  /** 开着的页面订阅请求；返回退订函数（给 useEffect 的清理用） */
  subscribe(listener: IntentListener): () => void;
}

export function createPageIntent(now: () => number = Date.now): PageIntent {
  const inner = createPayloadIntent<true>(now);
  return {
    request: () => inner.request(true),
    take: () => inner.take() === true,
    clear: inner.clear,
    subscribe: inner.subscribe,
  };
}

/** 带内容的一次性请求（比如「打开抽奖页并滚到 3 号奖池」）；规则同 PageIntent */
export interface PayloadIntent<T> {
  /** 发出请求：记下内容，并通知开着的页面（新请求替换还没读的旧请求） */
  request(payload: T): void;
  /** 读取但不消费：几秒内发出的返回内容，过期或没有返回 undefined（过期时清掉） */
  peek(): T | undefined;
  /** 页面读取请求：几秒内发出的返回内容，过期或没有返回 undefined；读过就清掉 */
  take(): T | undefined;
  /** 退出或换账号时清掉还没消费的请求 */
  clear(): void;
  /** 开着的页面订阅请求；返回退订函数（给 useEffect 的清理用） */
  subscribe(listener: IntentListener): () => void;
}

export function createPayloadIntent<T>(
  now: () => number = Date.now,
): PayloadIntent<T> {
  let pending: { payload: T; requestedAt: number } | null = null;
  // 每次订阅、退订都换一个新数组：通知途中有人退订也不影响这一轮
  let listeners: readonly IntentListener[] = [];

  return {
    request(payload) {
      pending = { payload, requestedAt: now() };
      listeners.forEach((listener) => listener());
    },
    peek() {
      const current = pending;
      if (current === null) return undefined;
      if (now() - current.requestedAt > INTENT_TTL_MS) {
        pending = null;
        return undefined;
      }
      return current.payload;
    },
    take() {
      const current = pending;
      pending = null;
      if (current === null || now() - current.requestedAt > INTENT_TTL_MS) {
        return undefined;
      }
      return current.payload;
    },
    clear() {
      pending = null;
    },
    subscribe(listener) {
      listeners = [...listeners, listener];
      return () => {
        listeners = listeners.filter((item) => item !== listener);
      };
    },
  };
}
