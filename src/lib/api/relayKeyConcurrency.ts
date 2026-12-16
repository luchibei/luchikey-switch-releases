import { z } from "zod";
import { list, num, relayCall } from "./relayGateway";

const ConcurrencyItemSchema = z
  .object({
    id: num(),
    current_concurrency: num(),
    current_waiting: num(),
  })
  .transform((item) => ({
    id: item.id,
    currentConcurrency: item.current_concurrency,
    currentWaiting: item.current_waiting,
  }));

const QueuePolicySchema = z
  .object({
    max_waiting: num(),
    timeout_seconds: num(),
  })
  .transform((p) => ({
    maxWaiting: p.max_waiting,
    timeoutSeconds: p.timeout_seconds,
  }));

const KeysConcurrencySchema = z
  .object({
    queue_policy: QueuePolicySchema.nullish().transform(
      (v) => v ?? { maxWaiting: 0, timeoutSeconds: 0 },
    ),
    items: list(ConcurrencyItemSchema),
  })
  .transform((d) => ({
    queuePolicy: d.queue_policy,
    items: d.items,
  }));

export type KeyConcurrencyItem = z.output<typeof ConcurrencyItemSchema>;
export type KeysConcurrencySnapshot = z.output<typeof KeysConcurrencySchema>;

const MAX_IDS_PER_QUERY = 100;
const MAX_IDS_QUERY_CHARS = 1500;

function chunkConcurrencyIds(ids: readonly number[]): number[][] {
  const chunks: number[][] = [];
  let current: number[] = [];
  let currentChars = 0;

  for (const id of ids) {
    const tokenLen = String(id).length;
    const nextChars =
      current.length === 0 ? tokenLen : currentChars + 1 + tokenLen;
    if (
      current.length >= MAX_IDS_PER_QUERY ||
      (current.length > 0 && nextChars > MAX_IDS_QUERY_CHARS)
    ) {
      chunks.push(current);
      current = [id];
      currentChars = tokenLen;
    } else {
      current.push(id);
      currentChars = nextChars;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

export const keyConcurrencyApi = {
  list: async (ids: readonly number[]): Promise<KeysConcurrencySnapshot> => {
    const unique = Array.from(new Set(ids.filter((id) => id > 0)));
    if (unique.length === 0) {
      return { queuePolicy: { maxWaiting: 0, timeoutSeconds: 0 }, items: [] };
    }
    const items: KeyConcurrencyItem[] = [];
    let queuePolicy = { maxWaiting: 0, timeoutSeconds: 0 };
    for (const chunk of chunkConcurrencyIds(unique)) {
      const res = await relayCall("keys.concurrency", KeysConcurrencySchema, {
        query: { ids: chunk.join(",") },
      });
      queuePolicy = res.queuePolicy;
      items.push(...res.items);
    }
    return { queuePolicy, items };
  },
};
