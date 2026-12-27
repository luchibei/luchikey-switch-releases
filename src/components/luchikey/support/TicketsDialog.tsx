import { useState, type SetStateAction } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { isImeComposing } from "@/utils/domUtils";
import {
  TICKET_FILTERS,
  type Ticket,
  type TicketFilter,
} from "@/lib/api/relayTickets";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { TicketCreateView } from "./TicketCreateView";
import { TicketListView } from "./TicketListView";
import { TicketThreadView } from "./TicketThreadView";
import type { TicketPrefill } from "./ticketDraft";
import {
  clearCreateDraft,
  readCreateDraft,
  readReplyDrafts,
  writeCreateDraft,
  writeReplyDraft,
} from "./ticketDraftStorage";
import { EMPTY_DRAFT, draftFromPrefill, type CreateDraft } from "./ticketForm";

/**
 * 对话框的大小固定：在列表、提交、对话之间切换时不忽大忽小；窗口矮时（1000×600）收到 90vh，
 * 各页只滚中间那一块，标题和底下的按钮（对话里还有回复框）一直看得见。
 */
const TICKETS_DIALOG_CLASS = "h-[min(640px,90vh)] max-w-[680px]";
/** 列表的筛选记在本机（和「我的订单」一样） */
const FILTER_STORAGE_KEY = "luchikey-tickets-filter";

type TicketView =
  | { kind: "list" }
  | { kind: "create" }
  /** `preview`：从列表点进来的那一行，对话取到之前顶部先用它（标题、状态不闪） */
  | { kind: "thread"; id: number; preview: Ticket | null };

function readFilter(): TicketFilter {
  try {
    const saved = localStorage.getItem(FILTER_STORAGE_KEY);
    return (TICKET_FILTERS as readonly string[]).includes(saved ?? "")
      ? (saved as TicketFilter)
      : "all";
  } catch {
    return "all";
  }
}

function writeFilter(filter: TicketFilter) {
  try {
    localStorage.setItem(FILTER_STORAGE_KEY, filter);
  } catch {
    // 记不住只是下次回到「全部」
  }
}

export interface TicketsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 带上时直接进「提交工单」，标题、正文（和想选的分类）预先填好 */
  prefill: TicketPrefill | null;
  /** 带上时直接打开指定工单的对话视图 */
  initialTicketId?: number | null;
  /** 当前账号 ID：用于按账号在 sessionStorage 持久化未提交的新建/回复草稿 */
  userId?: number | null;
  /**
   * 关掉以后焦点去哪儿（`SupportCenterProvider` 送回打开它的按钮）。不给就照 Radix 的默认：
   * 回到 DialogTrigger，这里没有 Trigger，焦点会落到 body
   */
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * 我的工单（原生）：列表 → 对话，或者 → 提交工单 → 新工单的对话，一个对话框里来回切。
 * 在提交工单、对话里按 Esc 先回到列表（草稿、回复都留着），在列表里再按才关掉（和公告一样）。
 * 未提交的新建工单与各工单回复草稿按 `userId` 保存在 `sessionStorage`，关闭重开不会丢失；退出/切号时清除。
 */
export function TicketsDialog({
  open,
  onOpenChange,
  prefill,
  initialTicketId = null,
  userId: userIdProp,
  onCloseAutoFocus,
}: TicketsDialogProps) {
  const relay = useRelayAccount();
  const userId = userIdProp ?? relay?.status?.user?.id ?? null;
  const [creating, setCreating] = useState(false);
  const [threadBusy, setThreadBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && (creating || threadBusy)) return;
        onOpenChange(next);
      }}
    >
      <TicketsBody
        prefill={prefill}
        initialTicketId={initialTicketId}
        userId={userId}
        creating={creating}
        onCreatingChange={setCreating}
        threadBusy={threadBusy}
        onThreadBusyChange={setThreadBusy}
        onClose={() => {
          if (!creating && !threadBusy) onOpenChange(false);
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      />
    </Dialog>
  );
}

interface TicketsBodyProps {
  prefill: TicketPrefill | null;
  initialTicketId: number | null;
  userId: number | null;
  creating: boolean;
  onCreatingChange: (creating: boolean) => void;
  threadBusy: boolean;
  onThreadBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * 对话框里现在是哪一页；没提交的工单、各张工单没发出去的回复、正在提交的工单都记在这里。
 * 未提交草稿同步写入按 `userId` 隔离的 `sessionStorage`，误关弹窗后再次打开自动恢复。
 */
function TicketsBody({
  prefill,
  initialTicketId,
  userId,
  creating,
  onCreatingChange,
  threadBusy,
  onThreadBusyChange,
  onClose,
  onCloseAutoFocus,
}: TicketsBodyProps) {
  const [view, setView] = useState<TicketView>(() =>
    prefill
      ? { kind: "create" }
      : initialTicketId != null
        ? { kind: "thread", id: initialTicketId, preview: null }
        : { kind: "list" },
  );
  const [filter, setFilter] = useState<TicketFilter>(readFilter);
  const [savedDraftBackup, setSavedDraftBackup] = useState<CreateDraft | null>(
    () => {
      if (!prefill) return null;
      const existing = readCreateDraft(userId);
      if (
        existing &&
        (existing.title.trim() !== "" || existing.body.trim() !== "")
      ) {
        return existing;
      }
      return null;
    },
  );
  const [draft, setDraftState] = useState<CreateDraft>(() =>
    prefill
      ? draftFromPrefill(prefill)
      : (readCreateDraft(userId) ?? EMPTY_DRAFT),
  );
  const [replies, setReplies] = useState<Readonly<Record<number, string>>>(() =>
    readReplyDrafts(userId),
  );

  const setDraft = (action: SetStateAction<CreateDraft>) => {
    setDraftState((current) => {
      const next = typeof action === "function" ? action(current) : action;
      if (savedDraftBackup === null) {
        writeCreateDraft(userId, next);
      }
      return next;
    });
  };

  const chooseFilter = (next: TicketFilter) => {
    setFilter(next);
    writeFilter(next);
  };
  const showList = () => {
    onThreadBusyChange(false);
    setView({ kind: "list" });
  };
  const openCreate = () => {
    onThreadBusyChange(false);
    setView({ kind: "create" });
  };
  const openThread = (id: number, preview: Ticket | null = null) => {
    onThreadBusyChange(false);
    setView({ kind: "thread", id, preview });
  };

  // Esc：输入法组字期间放行消候选但不关窗口；提交工单、对话里先回到列表（和左上角的「返回」一样），在列表里才关掉对话框
  const handleEscape = (event: KeyboardEvent) => {
    if (event.defaultPrevented || isImeComposing(event)) {
      event.preventDefault();
      return;
    }
    if (view.kind === "list") return;
    event.preventDefault();
    if (!creating && !threadBusy) showList();
  };

  const renderView = () => {
    switch (view.kind) {
      case "create":
        return (
          <TicketCreateView
            draft={draft}
            onDraftChange={setDraft}
            sending={creating}
            onSendingChange={onCreatingChange}
            onBack={showList}
            onShowOpen={() => {
              chooseFilter("open");
              showList();
            }}
            onCreated={(id) => {
              clearCreateDraft(userId);
              setSavedDraftBackup(null);
              setDraftState(EMPTY_DRAFT);
              openThread(id);
            }}
            savedDraftBanner={
              savedDraftBackup
                ? {
                    onRestore: () => {
                      const restored = savedDraftBackup;
                      setSavedDraftBackup(null);
                      setDraftState(restored);
                      writeCreateDraft(userId, restored);
                    },
                    onDiscard: () => {
                      setSavedDraftBackup(null);
                      writeCreateDraft(userId, draft);
                    },
                  }
                : undefined
            }
            onClose={onClose}
          />
        );
      case "thread": {
        const { id, preview } = view;
        return (
          <TicketThreadView
            // 换一张工单：发送中、确认框这些状态从头来
            key={id}
            id={id}
            preview={preview}
            reply={replies[id] ?? ""}
            onReplyChange={(text) => {
              writeReplyDraft(userId, id, text);
              setReplies((current) => ({ ...current, [id]: text }));
            }}
            onBack={showList}
            onNewTicket={openCreate}
            onClose={onClose}
            onBusyChange={onThreadBusyChange}
          />
        );
      }
      default:
        return (
          <TicketListView
            filter={filter}
            onFilterChange={chooseFilter}
            onOpenTicket={(ticket) => openThread(ticket.id, ticket)}
            onCreate={openCreate}
            onClose={onClose}
          />
        );
    }
  };

  return (
    <DialogContent
      className={TICKETS_DIALOG_CLASS}
      data-testid="lk-tickets-dialog"
      onEscapeKeyDown={handleEscape}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {renderView()}
    </DialogContent>
  );
}
