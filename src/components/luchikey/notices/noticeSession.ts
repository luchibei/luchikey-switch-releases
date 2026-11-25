/**
 * 这次运行里已经弹过的公告（点了「稍后再看」或「我知道了」都记下）：这次运行里不再弹，
 * 下次启动时没标已读的再弹。按账号分开记（换个账号登录各弹各的）；只在内存里，不存盘。
 * 标已读失败时也记着，免得同一条反复弹。
 */

let shown: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function keyOf(userId: number, noticeId: number): string {
  return `${userId}:${noticeId}`;
}

export function rememberPopup(userId: number, noticeId: number): void {
  const key = keyOf(userId, noticeId);
  if (shown.has(key)) return;
  shown = new Set([...shown, key]);
  for (const listener of listeners) listener();
}

/** 给 useSyncExternalStore 用 */
export function subscribePopupMemory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function popupMemory(): ReadonlySet<string> {
  return shown;
}

/** 这个账号这次运行里弹过的公告 id */
export function shownPopupIds(
  memory: ReadonlySet<string>,
  userId: number,
): ReadonlySet<number> {
  const prefix = `${userId}:`;
  return new Set(
    [...memory]
      .filter((key) => key.startsWith(prefix))
      .map((key) => Number(key.slice(prefix.length))),
  );
}
