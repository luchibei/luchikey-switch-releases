import { forwardRef, type InputHTMLAttributes } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { FIELD_CLASS } from "./fieldStyles";

/** 6 位数字验证码 */
export const CODE_DIGITS = 6;

function extractCodeDigits(text: string): string {
  const contiguous = /(?<!\d)(\d{6})(?!\d)/.exec(text);
  if (contiguous) return contiguous[1];
  const split = /(?<!\d)(\d{3})[-\s](\d{3})(?!\d)/.exec(text);
  if (split) return `${split[1]}${split[2]}`;
  return text.replace(/\D/g, "").slice(0, CODE_DIGITS);
}

/**
 * 大号字的 6 位验证码框（邮件验证码、认证器上的动态码）。字距会在最后一位后面也留一截，
 * 左边多补同样宽的内边距，数字才居中（0.875rem 是 FIELD_CLASS 的 px-3.5）。
 */
const CODE_INPUT_CLASS =
  "lk-num h-14 ps-[calc(0.875rem_+_0.5em)] text-center font-mono text-[24px] font-semibold tracking-[0.5em]";

type CodeInputProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "onChange" | "value"
> & {
  value: string;
  /** 只留数字、最多 6 位 */
  onValueChange: (digits: string) => void;
  /** 输满（或粘贴进）6 位时调用：可以直接提交 */
  onComplete?: (digits: string) => void;
  /** 小号（放在一行里，和别的输入框一样高） */
  compact?: boolean;
};

export const CodeInput = forwardRef<HTMLInputElement, CodeInputProps>(
  function CodeInput(
    { value, onValueChange, onComplete, compact, className, onPaste, ...props },
    ref,
  ) {
    return (
      <Input
        ref={ref}
        inputMode="numeric"
        autoComplete="one-time-code"
        spellCheck={false}
        {...props}
        className={cn(
          FIELD_CLASS,
          compact
            ? "lk-num text-center font-mono tracking-[0.3em]"
            : CODE_INPUT_CLASS,
          className,
        )}
        value={value}
        onPaste={(event) => {
          onPaste?.(event);
          if (event.defaultPrevented || props.readOnly || props.disabled) {
            return;
          }
          const digits = extractCodeDigits(event.clipboardData.getData("text"));
          if (!digits) return;
          event.preventDefault();
          onValueChange(digits);
          if (digits.length === CODE_DIGITS) onComplete?.(digits);
        }}
        onChange={(event) => {
          const digits = event.target.value
            .replace(/\D/g, "")
            .slice(0, CODE_DIGITS);
          onValueChange(digits);
          if (digits.length === CODE_DIGITS) onComplete?.(digits);
        }}
      />
    );
  },
);
