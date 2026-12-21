export interface PriceIntentPayload {
  groupIds?: number[];
  keyName?: string;
  search?: string;
  platform?: string;
  section?: "pricing" | "channels";
}

const INTENT_TTL_MS = 5000;

let pending: { at: number; payload: PriceIntentPayload } | null = null;
let listeners: readonly (() => void)[] = [];

export function requestPriceView(payload: PriceIntentPayload): void {
  pending = { at: Date.now(), payload };
  listeners.forEach((listener) => listener());
}

export function takePriceViewPayload(): PriceIntentPayload | null {
  if (!pending || Date.now() - pending.at > INTENT_TTL_MS) {
    pending = null;
    return null;
  }
  const value = pending.payload;
  pending = null;
  return value;
}

export function clearPriceViewIntent(): void {
  pending = null;
}

export function subscribePriceViewRequest(listener: () => void): () => void {
  listeners = [...listeners, listener];
  return () => {
    listeners = listeners.filter((item) => item !== listener);
  };
}
