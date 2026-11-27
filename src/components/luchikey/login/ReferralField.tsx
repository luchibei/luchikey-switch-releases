import { forwardRef, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { affCodeFrom } from "./authRules";
import { FieldNote } from "./FieldNotes";

interface ReferralFieldProps {
  value: string;
  onValueChange: (value: string) => void;
  error?: string;
  disabled?: boolean;
}

/**
 * 推荐人的邀请码（网关的 `aff_code`，朋友邀请链接里 `aff=` 后面那串）。大多数人没有，
 * 先收在「有推荐人的邀请码？」后面，点开才出现输入框，光标直接放进去。整条邀请链接贴进来
 * 也行：取出里面的码，用户看得到最后交上去的是什么。
 */
export const ReferralField = forwardRef<HTMLInputElement, ReferralFieldProps>(
  function ReferralField(
    { value, onValueChange, error, disabled = false },
    ref,
  ) {
    const { t } = useTranslation();
    const id = useId();
    const errorId = useId();
    const [open, setOpen] = useState(value !== "");

    if (!open) {
      return (
        <PillButton
          variant="link"
          size="sm"
          className="-ms-3 self-start"
          disabled={disabled}
          onClick={() => setOpen(true)}
        >
          {t("luchikey.auth.register.affToggle")}
        </PillButton>
      );
    }
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id} className={FIELD_LABEL_CLASS}>
          {t("luchikey.auth.register.affCode")}
        </Label>
        <Input
          ref={ref}
          id={id}
          // 只在点开时挂上：这时焦点本来就在刚消失的按钮上
          autoFocus
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          className={FIELD_CLASS}
          placeholder={t("luchikey.auth.register.affPlaceholder")}
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => onValueChange(affCodeFrom(event.target.value))}
        />
        {error && (
          <FieldNote id={errorId} tone="error">
            {error}
          </FieldNote>
        )}
      </div>
    );
  },
);
