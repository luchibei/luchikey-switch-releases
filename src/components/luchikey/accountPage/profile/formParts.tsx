import type { FormEvent, ReactNode, Ref } from "react";
import { Info, TriangleAlert } from "lucide-react";
import { FIELD_LABEL_CLASS, PasswordInput } from "@/components/luchikey/kit";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/*
 * 改密码、绑定登录邮箱两个对话框共用的表单部件：带标签、说明和出错提示的一格，提示框，
 * 以及「中间滚动、底下按钮不动」的表单骨架（1000×600 的窗口里也放得下）。
 */

/** 交给输入框的无障碍属性：标签指向它，出错时标红，说明和出错提示都读得到 */
export interface FieldAria {
  id: string;
  "aria-invalid": true | undefined;
  "aria-describedby": string | undefined;
}

interface FormFieldProps {
  /** 输入框的 id（`useId()`），说明和出错提示的 id 由它派生 */
  id: string;
  label: ReactNode;
  /** 一直显示的说明（如「至少 6 个字符」） */
  hint?: ReactNode;
  /** 出错提示：红字，框标红 */
  error?: string | null;
  /** 框下面的一句状态（如「验证码已发到……」）：读屏会念；给了才有这一行 */
  status?: ReactNode;
  /** 输入框（或一行里的输入框加按钮） */
  children: (aria: FieldAria) => ReactNode;
}

export function FormField({
  id,
  label,
  hint,
  error,
  status,
  children,
}: FormFieldProps) {
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy =
    [error ? errorId : null, hint ? hintId : null]
      .filter((part): part is string => part !== null)
      .join(" ") || undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {label}
      </Label>
      {children({
        id,
        "aria-invalid": error ? true : undefined,
        "aria-describedby": describedBy,
      })}
      {error && (
        <p
          id={errorId}
          className="m-0 text-[12px] font-medium leading-4 text-[var(--lk-danger-fg)]"
        >
          {error}
        </p>
      )}
      {hint && (
        <p
          id={hintId}
          className="m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]"
        >
          {hint}
        </p>
      )}
      {status !== undefined && (
        <p
          role="status"
          className="m-0 text-[12px] font-medium leading-4 text-[var(--lk-status-ok-fg)] empty:hidden"
        >
          {status}
        </p>
      )}
    </div>
  );
}

interface PasswordFieldProps {
  id: string;
  inputRef: Ref<HTMLInputElement>;
  label: ReactNode;
  hint?: ReactNode;
  error: string | null;
  value: string;
  onValueChange: (value: string) => void;
  readOnly?: boolean;
  /** 当前密码 `current-password`，新设的密码 `new-password`（密码管理器靠它分辨） */
  autoComplete: "current-password" | "new-password";
}

/** 一格密码：标签、带「显示密码」的输入框、说明和出错提示 */
export function PasswordField({
  id,
  inputRef,
  label,
  hint,
  error,
  value,
  onValueChange,
  readOnly,
  autoComplete,
}: PasswordFieldProps) {
  return (
    <FormField id={id} label={label} hint={hint} error={error}>
      {(aria) => (
        <PasswordInput
          ref={inputRef}
          {...aria}
          readOnly={readOnly}
          autoComplete={autoComplete}
          value={value}
          onValueChange={onValueChange}
        />
      )}
    </FormField>
  );
}

type NoticeTone = "info" | "warn";

const NOTICE_CLASS: Record<NoticeTone, string> = {
  info: "bg-[var(--lk-notice-bg)] text-[var(--lk-ink-2)]",
  warn: "bg-[var(--lk-status-warn-bg)] text-[var(--lk-status-warn-fg)]",
};

const NOTICE_ICON_CLASS: Record<NoticeTone, string> = {
  info: "text-[var(--lk-status-info-fg)]",
  warn: "text-[var(--lk-status-warn-fg)]",
};

/** 浅色提示框：info 是说明，warn 是提醒（图标加文字，不只靠颜色） */
export function NoticeBox({
  tone = "info",
  children,
}: {
  tone?: NoticeTone;
  children: ReactNode;
}) {
  const Icon = tone === "warn" ? TriangleAlert : Info;
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 rounded-[16px] px-3 py-2.5 text-[12.5px] leading-[18px]",
        NOTICE_CLASS[tone],
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "lk-icon mt-px h-4 w-4 shrink-0",
          NOTICE_ICON_CLASS[tone],
        )}
      />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** 提示框里的几条说明 */
export function NoteList({ items }: { items: readonly string[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

/**
 * 对话框里的表单骨架：表单内容（`children`）在中间自己滚动，`actions`（DialogActions）钉在底下。
 * 表单本身也是能收缩的一列（min-h-0）：窗口矮时只有中间那块变矮，标题和按钮一直看得见。
 */
export function DialogForm({
  onSubmit,
  actions,
  children,
}: {
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <form
      noValidate
      className="flex min-h-0 flex-auto flex-col"
      onSubmit={onSubmit}
    >
      <div className="min-h-0 flex-auto overflow-y-auto">
        <div className="flex flex-col gap-3.5 px-7 pb-3 pt-2">{children}</div>
      </div>
      {actions}
    </form>
  );
}
