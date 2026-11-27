import { forwardRef, useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_CLASS, FIELD_LABEL_CLASS } from "@/components/luchikey/kit";
import { EXTRA_CODE_MAX_CHARS } from "./authRules";
import { FieldNote, type FieldNoteContent } from "./FieldNotes";

interface CheckedCodeFieldProps {
  label: string;
  placeholder: string;
  value: string;
  onValueChange: (value: string) => void;
  /** 离开输入框：去网关查这个码 */
  onBlur: () => void;
  /** 提交时查出的问题（比网关的结论优先显示） */
  error?: string;
  /** 网关查的结论：正在查、有效、无效、没查成 */
  note: FieldNoteContent | null;
  disabled?: boolean;
}

/**
 * 邀请码、优惠码：输入框下面一行显示网关查的结论。结论是离开输入框之后才回来的，
 * 那一行放在 aria-live 里，读屏用户在下一格也能听到「邀请码有效」。
 */
export const CheckedCodeField = forwardRef<
  HTMLInputElement,
  CheckedCodeFieldProps
>(function CheckedCodeField(
  {
    label,
    placeholder,
    value,
    onValueChange,
    onBlur,
    error,
    note,
    disabled = false,
  },
  ref,
) {
  const id = useId();
  const noteId = useId();
  const shown: FieldNoteContent | null = error
    ? { tone: "error", text: error }
    : note;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {label}
      </Label>
      <Input
        ref={ref}
        id={id}
        autoComplete="off"
        spellCheck={false}
        maxLength={EXTRA_CODE_MAX_CHARS}
        className={FIELD_CLASS}
        disabled={disabled}
        placeholder={placeholder}
        value={value}
        aria-invalid={shown?.tone === "error" ? true : undefined}
        aria-describedby={shown ? noteId : undefined}
        onChange={(event) => onValueChange(event.target.value)}
        onBlur={onBlur}
      />
      <div aria-live="polite">
        {shown && (
          <FieldNote id={noteId} tone={shown.tone}>
            {shown.text}
          </FieldNote>
        )}
      </div>
    </div>
  );
});
