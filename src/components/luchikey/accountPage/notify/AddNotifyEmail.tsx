import {
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";
import {
  CODE_DIGITS,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
  SendCodeButton,
  isImeComposing,
} from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { NotifyEmail } from "@/lib/api/relayProfile";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { RowNote } from "../parts";
import { EmailCodeEntry, useNotifyEmailCode } from "./EmailCodeEntry";
import { FieldError } from "./NoteParts";
import { sameEmail } from "./profileCache";

/** 邮箱大致的样子（网关会再严格校验）：@ 前后都有字、@ 后面有点、中间没有空格 */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** 网关存邮箱的长度上限 */
const EMAIL_MAX_CHARS = 255;

/**
 * 添加通知邮箱：填邮箱（和列表里的不分大小写查重）→ 发验证码 → 输满 6 位自动验证。验证成功前
 * 什么都不存（网关验证通过时才把邮箱加进列表）；发出验证码后邮箱先锁住，验证码是发给它的，
 * 要换邮箱点「改邮箱」重来。
 */
export function AddNotifyEmail({
  existing,
  firstEmail,
  onClose,
}: {
  existing: readonly NotifyEmail[];
  /** 列表还是空的（提醒现在发到登录邮箱）：说一声加了以后登录邮箱就不收了 */
  firstEmail: boolean;
  /** 验证成功或点了取消 */
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ids = { email: useId(), error: useId() };
  const emailInput = useRef<HTMLInputElement>(null);
  const sendButtonRef = useRef<HTMLButtonElement>(null);
  const [email, setEmail] = useState("");
  const [touched, setTouched] = useState(false);
  const flow = useNotifyEmailCode((verified) => {
    toast.success(t("luchikey.notify.emails.added", { email: verified }));
    onClose();
  });

  const normalized = email.trim();
  const wellFormed = EMAIL_PATTERN.test(normalized);
  const duplicate = existing.some((entry) =>
    sameEmail(entry.email, normalized),
  );
  // 重复马上说；格式不对等离开输入框再说（还没打完时不催）
  const emailError = duplicate
    ? t("luchikey.notify.emails.emailDuplicate")
    : touched && normalized !== "" && !wellFormed
      ? t("luchikey.notify.emails.emailInvalid")
      : null;
  const locked = flow.sentTo !== null;

  const changeEmail = () => {
    flow.reset();
    emailInput.current?.focus();
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (flow.verifying) return;
    if (!locked) {
      sendButtonRef.current?.click();
      return;
    }
    if (flow.code.length === CODE_DIGITS) {
      void flow.verify(flow.code);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "Escape" && !flow.verifying) {
      event.preventDefault();
      onClose();
    }
  };

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      onKeyDown={handleKeyDown}
      className="lk-shadow-hairline flex flex-col gap-2.5 rounded-[18px] bg-[var(--lk-page)] p-3"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.email} className={FIELD_LABEL_CLASS}>
          {t("luchikey.notify.emails.newEmail")}
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            ref={emailInput}
            id={ids.email}
            type="email"
            inputMode="email"
            autoComplete="email"
            autoFocus
            maxLength={EMAIL_MAX_CHARS}
            placeholder={t("luchikey.notify.emails.emailPlaceholder")}
            className={cn(FIELD_CLASS, "min-w-[200px] flex-1")}
            value={email}
            readOnly={locked}
            aria-invalid={emailError ? true : undefined}
            aria-describedby={emailError ? ids.error : undefined}
            onChange={(event) => setEmail(event.target.value)}
            onBlur={() => setTouched(true)}
          />
          {locked && (
            <PillButton
              variant="link"
              size="sm"
              disabled={flow.verifying}
              onClick={changeEmail}
            >
              {t("luchikey.notify.emails.changeEmail")}
            </PillButton>
          )}
          <SendCodeButton
            resetKey={normalized.toLowerCase()}
            ref={sendButtonRef}
            disabled={!wellFormed || duplicate || flow.verifying}
            onSend={() => flow.send(normalized)}
            onError={flow.sendFailed}
          />
        </div>
        {emailError && <FieldError id={ids.error}>{emailError}</FieldError>}
      </div>
      {firstEmail && (
        <RowNote>{t("luchikey.notify.emails.replacesLogin")}</RowNote>
      )}
      <EmailCodeEntry flow={flow} />
      <div className="flex justify-end">
        <PillButton
          variant="muted"
          size="sm"
          disabled={flow.verifying}
          onClick={onClose}
        >
          {t("luchikey.notify.emails.cancel")}
        </PillButton>
      </div>
    </form>
  );
}
