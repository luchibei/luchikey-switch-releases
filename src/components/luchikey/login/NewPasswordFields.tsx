import type { TFunction } from "i18next";
import { useId, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Label } from "@/components/ui/label";
import { FIELD_LABEL_CLASS, PasswordInput } from "@/components/luchikey/kit";
import { PASSWORD_MAX_BYTES, utf8Bytes } from "./authRules";
import { FieldNote } from "./FieldNotes";

const BYTE_WARN_THRESHOLD = 60;

/** 接近或超过 bcrypt 72 UTF-8 字节上限时返回实时提示（中文 3 字节、emoji 4 字节） */
export function passwordByteHint(
  t: TFunction,
  password: string,
): { text: string; tone: "warn" | "error" } | null {
  const bytes = utf8Bytes(password);
  if (bytes > PASSWORD_MAX_BYTES) {
    return {
      text: t("luchikey.auth.passwordBytesOver", {
        bytes,
        max: PASSWORD_MAX_BYTES,
        defaultValue: `已超出上限（${bytes}/${PASSWORD_MAX_BYTES} 字节；中文占 3 字节、表情占 4 字节）`,
      }),
      tone: "error",
    };
  }
  if (bytes >= BYTE_WARN_THRESHOLD) {
    const remaining = PASSWORD_MAX_BYTES - bytes;
    return {
      text: t("luchikey.auth.passwordBytesNear", {
        remaining,
        bytes,
        max: PASSWORD_MAX_BYTES,
        defaultValue: `剩余 ${remaining} 字节可用（${bytes}/${PASSWORD_MAX_BYTES} UTF-8 字节；中文占 3 字节、表情占 4 字节）`,
      }),
      tone: "warn",
    };
  }
  return null;
}

interface NewPasswordFieldsProps {
  password: string;
  confirm: string;
  onPasswordChange: (value: string) => void;
  onConfirmChange: (value: string) => void;
  passwordLabel: string;
  confirmLabel: string;
  confirmPlaceholder: string;
  passwordError?: string;
  confirmError?: string;
  passwordRef?: Ref<HTMLInputElement>;
  confirmRef?: Ref<HTMLInputElement>;
  disabled?: boolean;
}

/**
 * 新密码 + 再输一次（注册、重设密码共用）。规则（至少 6 个字符）一直写在密码框下面，
 * 出错时那一行换成出错原因，表单不会跳。两格都标 new-password：密码管理器会记住新密码。
 */
export function NewPasswordFields({
  password,
  confirm,
  onPasswordChange,
  onConfirmChange,
  passwordLabel,
  confirmLabel,
  confirmPlaceholder,
  passwordError,
  confirmError,
  passwordRef,
  confirmRef,
  disabled = false,
}: NewPasswordFieldsProps) {
  const { t } = useTranslation();
  const ids = {
    password: useId(),
    passwordNote: useId(),
    confirm: useId(),
    confirmNote: useId(),
  };
  const byteHint = passwordByteHint(t, password);
  const noteTone = passwordError
    ? "error"
    : byteHint?.tone === "error"
      ? "error"
      : byteHint?.tone === "warn"
        ? "hint"
        : "hint";
  const noteText =
    passwordError ?? byteHint?.text ?? t("luchikey.auth.passwordHint");
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.password} className={FIELD_LABEL_CLASS}>
          {passwordLabel}
        </Label>
        <PasswordInput
          ref={passwordRef}
          id={ids.password}
          autoComplete="new-password"
          disabled={disabled}
          value={password}
          onValueChange={onPasswordChange}
          aria-invalid={
            passwordError || byteHint?.tone === "error" ? true : undefined
          }
          aria-describedby={ids.passwordNote}
        />
        <FieldNote id={ids.passwordNote} tone={noteTone}>
          {noteText}
        </FieldNote>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.confirm} className={FIELD_LABEL_CLASS}>
          {confirmLabel}
        </Label>
        <PasswordInput
          ref={confirmRef}
          id={ids.confirm}
          autoComplete="new-password"
          disabled={disabled}
          placeholder={confirmPlaceholder}
          value={confirm}
          onValueChange={onConfirmChange}
          aria-invalid={confirmError ? true : undefined}
          aria-describedby={confirmError ? ids.confirmNote : undefined}
        />
        {confirmError && (
          <FieldNote id={ids.confirmNote} tone="error">
            {confirmError}
          </FieldNote>
        )}
      </div>
    </>
  );
}
