import { useId } from "react";
import { useTranslation } from "react-i18next";
import { FIELD_CLASS, FormErrorAlert } from "@/components/luchikey/kit";
import { Textarea } from "@/components/ui/textarea";
import { TICKET_BODY_MAX, codePoints } from "@/lib/api/relayTickets";
import { cn } from "@/lib/utils";
import { CharCounter, SecretWarning } from "./TicketFormFields";
import { looksLikeSecret } from "./ticketDraft";
import { isSendShortcut, sendShortcutLabel } from "./ticketForm";

interface TicketReplyBoxProps {
  /** 这张工单还没发出去的回复 */
  value: string;
  onChange: (text: string) => void;
  onSend: () => void;
  /** 正在发：输入框只读（焦点留着，发完接着写） */
  sending: boolean;
  /** 禁用/临时禁用期间禁止回复 */
  disabled?: boolean;
  /** 网关配置的单条消息字符上限（按码位数），默认 `TICKET_BODY_MAX` */
  maxBodyChars?: number;
  /** 发送、关闭这些操作的出错提示 */
  error: string | null;
}

/**
 * 回复框：固定在对话下面（对话再长也看得见），Ctrl / ⌘ + Enter 发送，带字数；
 * 像是贴了 Key 时提醒一句。
 */
export function TicketReplyBox({
  value,
  onChange,
  onSend,
  sending,
  disabled = false,
  maxBodyChars,
  error,
}: TicketReplyBoxProps) {
  const { t } = useTranslation();
  const id = useId();
  const hintId = useId();
  const errorId = useId();
  const maxChars =
    typeof maxBodyChars === "number" &&
    Number.isFinite(maxBodyChars) &&
    maxBodyChars > 0
      ? Math.floor(maxBodyChars)
      : TICKET_BODY_MAX;
  const count = codePoints(value.trim());
  const describedBy = [hintId, error ? errorId : null]
    .filter((item): item is string => item !== null)
    .join(" ");
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t border-[color:var(--lk-line-soft)] px-7 pt-3">
      <label htmlFor={id} className="sr-only">
        {t("luchikey.tickets.thread.replyLabel")}
      </label>
      <Textarea
        id={id}
        rows={3}
        // 打开（或重新打开）一张工单就能直接写回复
        autoFocus={!disabled}
        value={value}
        disabled={disabled}
        readOnly={sending}
        aria-busy={sending || undefined}
        aria-invalid={count > maxChars || undefined}
        aria-describedby={describedBy}
        placeholder={t("luchikey.tickets.thread.replyPlaceholder")}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (disabled || !isSendShortcut(event)) return;
          event.preventDefault();
          onSend();
        }}
        className={cn(
          FIELD_CLASS,
          "h-auto max-h-[160px] min-h-[76px] resize-none py-2 leading-5",
        )}
      />
      {looksLikeSecret(value) && <SecretWarning />}
      <div
        id={hintId}
        className="flex items-center justify-between gap-3 text-[11.5px] leading-4 text-[var(--lk-ink-3)]"
      >
        <span>
          {t("luchikey.tickets.thread.sendHint", {
            keys: sendShortcutLabel(),
          })}
        </span>
        <CharCounter count={count} max={maxChars} />
      </div>
      {error && (
        <div id={errorId}>
          <FormErrorAlert>{error}</FormErrorAlert>
        </div>
      )}
    </div>
  );
}
