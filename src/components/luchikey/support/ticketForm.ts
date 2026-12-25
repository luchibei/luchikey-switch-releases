import {
  TICKET_BODY_MAX,
  TICKET_TITLE_MAX,
  codePoints,
  type TicketMessage,
} from "@/lib/api/relayTickets";
import { isMac } from "@/lib/platform";
import { matchCategory, type TicketPrefill } from "./ticketDraft";

/** 「提交工单」还没提交的内容：对话框开着时在列表、对话之间来回切换不丢 */
export interface CreateDraft {
  title: string;
  body: string;
  /** 用户点选的分类；null = 还没点过（用 `wanted`） */
  category: string | null;
  /** 预填想选的分类（网关的分类名）；网关的分类里有它（不分大小写）才选上 */
  wanted: string;
}

export const EMPTY_DRAFT: CreateDraft = {
  title: "",
  body: "",
  category: null,
  wanted: "",
};

export function draftFromPrefill(prefill: TicketPrefill | null): CreateDraft {
  return prefill
    ? {
        title: prefill.title,
        body: prefill.body,
        category: null,
        wanted: prefill.category ?? "",
      }
    : EMPTY_DRAFT;
}

/** 现在选中的分类（用网关的写法）；网关的分类里没有它时是空串 */
export function chosenCategory(
  draft: Pick<CreateDraft, "category" | "wanted">,
  categories: readonly string[],
): string {
  return matchCategory(draft.category ?? draft.wanted, categories);
}

export type FieldProblem = "required" | "tooLong";

/** 提交前发现的问题（和网关一样：去掉首尾空白后按码位数算长度） */
export interface DraftProblems {
  category?: "required";
  title?: FieldProblem;
  body?: FieldProblem;
}

function textProblem(text: string, max: number): FieldProblem | undefined {
  const value = text.trim();
  if (value === "") return "required";
  return codePoints(value) > max ? "tooLong" : undefined;
}

/** 网关配了分类时必须选一个；标题、正文都要有，且不超过网关的上限 */
export function draftProblems(
  input: { category: string; title: string; body: string },
  categories: readonly string[],
  maxBodyChars: number = TICKET_BODY_MAX,
): DraftProblems {
  const maxChars =
    typeof maxBodyChars === "number" &&
    Number.isFinite(maxBodyChars) &&
    maxBodyChars > 0
      ? Math.floor(maxBodyChars)
      : TICKET_BODY_MAX;
  const title = textProblem(input.title, TICKET_TITLE_MAX);
  const body = textProblem(input.body, maxChars);
  return {
    ...(categories.length > 0 && input.category === ""
      ? { category: "required" as const }
      : {}),
    ...(title ? { title } : {}),
    ...(body ? { body } : {}),
  };
}

export function hasProblems(problems: DraftProblems): boolean {
  return Object.keys(problems).length > 0;
}

/** 回复：空的不发，太长的提示 */
export function replyProblem(
  text: string,
  maxBodyChars: number = TICKET_BODY_MAX,
): FieldProblem | undefined {
  const maxChars =
    typeof maxBodyChars === "number" &&
    Number.isFinite(maxBodyChars) &&
    maxBodyChars > 0
      ? Math.floor(maxBodyChars)
      : TICKET_BODY_MAX;
  return textProblem(text, maxChars);
}

/** 正在发的回复先放进对话（「发送中…」），用负数 id：网关的 id 都是正数，回应到了整份换掉 */
export function sendingMessage(body: string, now: number): TicketMessage {
  return {
    id: -now,
    fromStaff: false,
    body,
    createdAt: new Date(now).toISOString(),
  };
}

export function isSendingMessage(message: TicketMessage): boolean {
  return message.id < 0;
}

interface ShortcutEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  nativeEvent: { isComposing?: boolean; keyCode?: number };
}

/** Ctrl / ⌘ + Enter 发送（输入法正在选字时不算，兼容 WebKit keyCode 229） */
export function isSendShortcut(event: ShortcutEvent): boolean {
  return (
    event.key === "Enter" &&
    (event.ctrlKey || event.metaKey) &&
    event.nativeEvent.isComposing !== true &&
    event.nativeEvent.keyCode !== 229
  );
}

/** 快捷键的写法：macOS 上是 ⌘，其余是 Ctrl */
export function sendShortcutLabel(): string {
  return isMac() ? "⌘+Enter" : "Ctrl+Enter";
}
