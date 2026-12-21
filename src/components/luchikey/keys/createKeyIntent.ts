export interface CreateKeyIntentPayload {
  groupId?: number;
  allowedModels?: string[];
}

const INTENT_TTL_MS = 5000;

let requested: { at: number; payload?: CreateKeyIntentPayload } | null = null;
let listeners: readonly (() => void)[] = [];

/** 别的地方（首页、钱包栏的「新建 Key」、价格页分组直达）要求在 API Key 页弹出新建对话框。 */
export function requestCreateKey(payload?: CreateKeyIntentPayload): void {
  requested = { at: Date.now(), payload };
  listeners.forEach((listener) => listener());
}

export function takeCreateKeyPayload(): CreateKeyIntentPayload | null {
  if (!requested || Date.now() - requested.at > INTENT_TTL_MS) {
    requested = null;
    return null;
  }
  const payload = requested.payload ?? {};
  requested = null;
  return payload;
}

export function takeCreateKeyRequest(): boolean {
  return takeCreateKeyPayload() !== null;
}

export function clearCreateKeyIntent(): void {
  requested = null;
}

/** 开着的 Key 页订阅新建请求；返回退订函数（给 useEffect 的清理用） */
export function subscribeCreateKeyRequest(listener: () => void): () => void {
  listeners = [...listeners, listener];
  return () => {
    listeners = listeners.filter((item) => item !== listener);
  };
}
