import type { RelayApiKey } from "@/lib/api/relayAccount";

const EXACT_STUDIO_KEYS = new Set([
  "luchikey-default-image",
  "xinghui-default-image",
  "xinghui-gemini-image",
  "xinghui-grok-image",
  "xinghui-image-chat",
  "xinghui-text-chat",
  "xinghui-text-chat-pro",
  "生图",
]);

const STUDIO_KEY_PREFIXES = ["xinghui-", "luchikey-system-"] as const;

/** 判断是否由在线工作台（生图/对话）自动创建并维护的 Key */
export function isStudioManagedKey(
  key: Partial<Pick<RelayApiKey, "name">>,
): boolean {
  const name = (key.name ?? "").trim();
  const lower = name.toLowerCase();
  if (EXACT_STUDIO_KEYS.has(lower) || EXACT_STUDIO_KEYS.has(name)) {
    return true;
  }
  return STUDIO_KEY_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function splitStudioManagedKeys<T extends Pick<RelayApiKey, "name">>(
  keys: readonly T[],
): { regular: T[]; managed: T[] } {
  const regular: T[] = [];
  const managed: T[] = [];
  for (const key of keys) {
    if (isStudioManagedKey(key)) managed.push(key);
    else regular.push(key);
  }
  return { regular, managed };
}
