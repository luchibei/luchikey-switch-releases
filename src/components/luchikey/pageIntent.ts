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
  let requestedAt: number | null = null;
  // 每次订阅、退订都换一个新数组：通知途中有人退订也不影响这一轮
  let listeners: readonly IntentListener[] = [];

  return {
    request() {
      requestedAt = now();
      listeners.forEach((listener) => listener());
    },
    take() {
      const fresh =
        requestedAt !== null && now() - requestedAt <= INTENT_TTL_MS;
      requestedAt = null;
      return fresh;
    },
    clear() {
      requestedAt = null;
    },
    subscribe(listener) {
      listeners = [...listeners, listener];
      return () => {
        listeners = listeners.filter((item) => item !== listener);
      };
    },
  };
}
