import { isRelayError } from "@/lib/api/relayAccount";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import type { TFunction } from "i18next";

export const BULK_BATCH_SIZE = 5;

export interface BulkFailure<T> {
  item: T;
  error: unknown;
}

export interface BulkResult<T> {
  succeeded: T[];
  failed: BulkFailure<T>[];
  skipped: T[];
  authAborted: boolean;
}

/** 把批量操作中失败与因登录失效跳过的条目格式化为逐条原因列表 */
export function formatBulkFailureLines<T extends { id: number; name: string }>(
  t: TFunction,
  result: Pick<BulkResult<T>, "failed" | "skipped">,
): string[] {
  return [
    ...result.failed.map(
      ({ item, error }) =>
        `#${item.id} ${item.name}：${relayErrorMessage(t, error)}`,
    ),
    ...result.skipped.map(
      (item) =>
        `#${item.id} ${item.name}：${t("luchikey.keyTools.bulk.skippedAuth")}`,
    ),
  ];
}

function isAuthError(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.kind === "sessionExpired" || error.kind === "notSignedIn")
  );
}

/** 每批最多 5 个并发执行，遇到 sessionExpired/notSignedIn 立即停止并把剩余项记为 skipped */
export async function runBulk<T>(
  items: readonly T[],
  action: (item: T) => Promise<unknown>,
  onAuthError?: (error: unknown) => void,
): Promise<BulkResult<T>> {
  const succeeded: T[] = [];
  const failed: BulkFailure<T>[] = [];
  const skipped: T[] = [];
  let authAborted = false;

  for (let i = 0; i < items.length; i += BULK_BATCH_SIZE) {
    if (authAborted) {
      skipped.push(...items.slice(i));
      break;
    }
    const batch = items.slice(i, i + BULK_BATCH_SIZE);
    const results = await Promise.allSettled(batch.map((item) => action(item)));
    let authErr: unknown = null;

    results.forEach((result, idx) => {
      const item = batch[idx];
      if (result.status === "fulfilled") {
        succeeded.push(item);
      } else {
        failed.push({ item, error: result.reason });
        if (!authErr && isAuthError(result.reason)) {
          authErr = result.reason;
        }
      }
    });

    if (authErr) {
      authAborted = true;
      onAuthError?.(authErr);
    }
  }

  return { succeeded, failed, skipped, authAborted };
}
