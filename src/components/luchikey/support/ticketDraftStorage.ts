import type { CreateDraft } from "./ticketForm";

/**
 * 工单新建草稿与回复草稿的 `sessionStorage` 持久化（按账号隔离，退出或切号时清除）：
 * 防止误点遮罩或关闭工单弹窗时丢失尚未提交的长故障描述或客服回复。
 */
const DRAFT_PREFIX = "luchikey:ticket-draft:";

function userPrefix(userId: number | null | undefined): string | null {
  if (typeof userId !== "number" || !Number.isInteger(userId) || userId <= 0) {
    return null;
  }
  return `${DRAFT_PREFIX}u${userId}:`;
}

function createKey(userId: number | null | undefined): string | null {
  const prefix = userPrefix(userId);
  return prefix ? `${prefix}create` : null;
}

function replyKey(
  userId: number | null | undefined,
  ticketId: number,
): string | null {
  const prefix = userPrefix(userId);
  return prefix && ticketId > 0 ? `${prefix}reply:${ticketId}` : null;
}

export function isCreateDraftEmpty(draft: CreateDraft): boolean {
  return (
    draft.title.trim() === "" &&
    draft.body.trim() === "" &&
    (draft.category === null || draft.category.trim() === "") &&
    draft.wanted.trim() === ""
  );
}

export function readCreateDraft(
  userId: number | null | undefined,
): CreateDraft | null {
  const key = createKey(userId);
  if (!key) return null;
  try {
    const raw = window.sessionStorage?.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CreateDraft>;
    if (!parsed || typeof parsed !== "object") return null;
    const draft: CreateDraft = {
      category: typeof parsed.category === "string" ? parsed.category : null,
      wanted: typeof parsed.wanted === "string" ? parsed.wanted : "",
      title: typeof parsed.title === "string" ? parsed.title : "",
      body: typeof parsed.body === "string" ? parsed.body : "",
    };
    return isCreateDraftEmpty(draft) ? null : draft;
  } catch {
    return null;
  }
}

export function writeCreateDraft(
  userId: number | null | undefined,
  draft: CreateDraft,
): void {
  const key = createKey(userId);
  if (!key) return;
  try {
    if (isCreateDraftEmpty(draft)) {
      window.sessionStorage?.removeItem(key);
    } else {
      window.sessionStorage?.setItem(key, JSON.stringify(draft));
    }
  } catch {
    // 隐私模式或存储配额不足时静默退回内存态
  }
}

export function clearCreateDraft(userId: number | null | undefined): void {
  const key = createKey(userId);
  if (!key) return;
  try {
    window.sessionStorage?.removeItem(key);
  } catch {
    // ignore
  }
}

export function readReplyDrafts(
  userId: number | null | undefined,
): Record<number, string> {
  const prefix = userPrefix(userId);
  if (!prefix) return {};
  const replyPrefix = `${prefix}reply:`;
  const result: Record<number, string> = {};
  try {
    const storage = window.sessionStorage;
    if (!storage) return result;
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (!k || !k.startsWith(replyPrefix)) continue;
      const id = Number(k.slice(replyPrefix.length));
      if (!Number.isInteger(id) || id <= 0) continue;
      const value = storage.getItem(k);
      if (typeof value === "string" && value !== "") {
        result[id] = value;
      }
    }
  } catch {
    // ignore
  }
  return result;
}

export function writeReplyDraft(
  userId: number | null | undefined,
  ticketId: number,
  text: string,
): void {
  const key = replyKey(userId, ticketId);
  if (!key) return;
  try {
    if (text === "") {
      window.sessionStorage?.removeItem(key);
    } else {
      window.sessionStorage?.setItem(key, text);
    }
  } catch {
    // ignore
  }
}

export function clearTicketDraftsForUser(
  userId: number | null | undefined,
): void {
  const prefix = userPrefix(userId);
  if (!prefix) return;
  try {
    const storage = window.sessionStorage;
    if (!storage) return;
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && k.startsWith(prefix)) keysToRemove.push(k);
    }
    for (const k of keysToRemove) {
      storage.removeItem(k);
    }
  } catch {
    // ignore
  }
}
