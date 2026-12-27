import { useContext, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { QueryClientContext } from "@tanstack/react-query";
import { Mail, MailPlus } from "lucide-react";
import {
  CodeInput,
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
  SendCodeButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { Profile } from "@/lib/api/relayProfile";
import { cn } from "@/lib/utils";
import { usePublicSettings } from "../account/queries";
import { useOpenGeneration, type DialogControl } from "./profile/dialogState";
import { passwordByteHint } from "../login/NewPasswordFields";
import { ForgotCurrentPasswordLink } from "./profile/ForgotCurrentPasswordLink";
import {
  DialogForm,
  FormField,
  NoteList,
  NoticeBox,
  PasswordField,
} from "./profile/formParts";
import {
  useLoginEmailForm,
  type BindField,
  type BindMode,
  type LoginEmailFormState,
} from "./profile/useLoginEmailForm";

type FieldIds = Record<BindField, string>;

export interface LoginEmailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  profile: Profile;
  /** 关掉以后焦点去哪儿（行里的按钮）；不给时 Radix 找不到触发器，焦点落到 body */
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * 绑定或更换登录邮箱：新邮箱 → 发验证码到新邮箱 → 6 位验证码 → 密码（换邮箱要当前密码；
 * 第三方登录注册的账号第一次绑定时设一个登录密码，再输一次）。提交前说清楚：验证码 15 分钟
 * 有效、能试 5 次，密码输错也会用掉验证码，成功后所有设备都退出、用新邮箱重新登录。
 * 请求回来之前关不掉、按钮转圈。
 */
export function LoginEmailDialog({
  open,
  onOpenChange,
  profile,
  onCloseAutoFocus,
}: LoginEmailDialogProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const generation = useOpenGeneration(open);
  const firstBind = !profile.emailBound;

  const requestOpenChange = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={requestOpenChange}>
      <DialogContent
        className={cn(NARROW_DIALOG_CLASS, "max-h-[90vh]")}
        data-testid="lk-login-email-dialog"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeading
          icon={firstBind ? MailPlus : Mail}
          tone={firstBind ? "amber" : "blue"}
          title={
            firstBind
              ? t("luchikey.loginEmail.bindTitle")
              : t("luchikey.loginEmail.changeTitle")
          }
          description={
            <>
              <span>
                {firstBind
                  ? t("luchikey.loginEmail.bindHint")
                  : t("luchikey.loginEmail.changeHint", {
                      email: profile.email,
                    })}
              </span>
              <span className="sr-only">
                {" "}
                {t("luchikey.loginEmail.notes.signOut")}
              </span>
            </>
          }
        />
        <LoginEmailForm
          key={generation}
          mode={{ currentEmail: profile.email, firstBind }}
          busy={busy}
          onBusyChange={setBusy}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function LoginEmailForm({
  mode,
  ...control
}: DialogControl & { mode: BindMode }) {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const ids: FieldIds = {
    email: useId(),
    code: useId(),
    password: useId(),
    confirm: useId(),
  };
  const form = useLoginEmailForm(mode, control);
  const notes = [
    t("luchikey.loginEmail.notes.code"),
    // 第一次绑定不核对密码（是新设的），不会因为密码用掉验证码
    ...(mode.firstBind ? [] : [t("luchikey.loginEmail.notes.password")]),
  ];

  return (
    <DialogForm
      onSubmit={(event) => void form.submit(event)}
      actions={
        <BindActions
          firstBind={mode.firstBind}
          busy={control.busy}
          onClose={control.onClose}
        />
      }
    >
      <NoticeBox tone="warn">
        {t("luchikey.loginEmail.notes.signOut")}
      </NoticeBox>
      <EmailField
        form={form}
        id={ids.email}
        firstBind={mode.firstBind}
        busy={control.busy}
      />
      <CodeField form={form} id={ids.code} busy={control.busy} />
      <BindPasswordFields
        form={form}
        ids={ids}
        firstBind={mode.firstBind}
        currentEmail={mode.currentEmail}
        busy={control.busy}
      />
      <NoticeBox>
        <NoteList items={notes} />
        {queryClient && <McpEmailResetHint />}
      </NoticeBox>
      {form.errors.form && <FormErrorAlert>{form.errors.form}</FormErrorAlert>}
    </DialogForm>
  );
}

function EmailField({
  form,
  id,
  firstBind,
  busy,
}: {
  form: LoginEmailFormState;
  id: string;
  firstBind: boolean;
  busy: boolean;
}) {
  const { t } = useTranslation();
  return (
    <FormField
      id={id}
      label={
        firstBind
          ? t("luchikey.loginEmail.bindEmail")
          : t("luchikey.loginEmail.newEmail")
      }
      error={form.errors.email}
    >
      {(aria) => (
        <Input
          ref={form.refs.email}
          {...aria}
          type="email"
          inputMode="email"
          autoComplete="email"
          readOnly={busy}
          placeholder={t("luchikey.loginEmail.emailPlaceholder")}
          className={FIELD_CLASS}
          value={form.values.email}
          onChange={(event) => form.update("email", event.target.value)}
        />
      )}
    </FormField>
  );
}

/** 验证码框和「发送验证码」在一行；发出去以后下面说发到了哪里 */
function CodeField({
  form,
  id,
  busy,
}: {
  form: LoginEmailFormState;
  id: string;
  busy: boolean;
}) {
  const { t } = useTranslation();
  return (
    <FormField
      id={id}
      label={t("luchikey.loginEmail.code")}
      error={form.errors.code}
      status={form.sentStatus}
    >
      {(aria) => (
        <div className="flex items-center gap-2">
          <CodeInput
            ref={form.refs.code}
            {...aria}
            compact
            readOnly={busy}
            className="min-w-0 flex-1"
            placeholder={t("luchikey.loginEmail.codePlaceholder")}
            value={form.values.code}
            onValueChange={(digits) => form.update("code", digits)}
            onComplete={form.codeComplete}
          />
          <SendCodeButton
            resetKey={form.sendKey}
            disabled={!form.canSend || busy}
            onSend={form.sendCode}
            onError={form.sendFailed}
          />
        </div>
      )}
    </FormField>
  );
}

/** 换邮箱：当前密码；第一次绑定：设一个登录密码，再输一次 */
function BindPasswordFields({
  form,
  ids,
  firstBind,
  currentEmail,
  busy,
}: {
  form: LoginEmailFormState;
  ids: FieldIds;
  firstBind: boolean;
  currentEmail: string;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const field = (name: "password" | "confirm") => ({
    id: ids[name],
    inputRef: form.refs[name],
    error: form.errors[name],
    value: form.values[name],
    readOnly: busy,
    onValueChange: (value: string) => form.update(name, value),
  });

  if (!firstBind) {
    return (
      <>
        <PasswordField
          {...field("password")}
          label={t("luchikey.loginEmail.currentPassword")}
          autoComplete="current-password"
        />
        <ForgotCurrentPasswordLink email={currentEmail} disabled={busy} />
      </>
    );
  }
  return (
    <>
      <PasswordField
        {...field("password")}
        label={t("luchikey.loginEmail.setPassword")}
        hint={
          passwordByteHint(t, form.values.password)?.text ??
          t("luchikey.loginEmail.setPasswordHint")
        }
        autoComplete="new-password"
      />
      <PasswordField
        {...field("confirm")}
        label={t("luchikey.loginEmail.confirmPassword")}
        autoComplete="new-password"
      />
    </>
  );
}

function BindActions({
  firstBind,
  busy,
  onClose,
}: {
  firstBind: boolean;
  busy: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <DialogActions>
      <PillButton variant="muted" disabled={busy} onClick={onClose}>
        {t("luchikey.loginEmail.cancel")}
      </PillButton>
      <PillButton
        type="submit"
        icon={firstBind ? MailPlus : Mail}
        loading={busy}
      >
        {firstBind
          ? t("luchikey.loginEmail.submitBind")
          : t("luchikey.loginEmail.submitChange")}
      </PillButton>
    </DialogActions>
  );
}

function McpEmailResetHint() {
  const { t } = useTranslation();
  const settings = usePublicSettings();
  if (!settings.data?.mcpEnabled) return null;
  return (
    <p className="m-0 mt-1 text-[12px] leading-4 text-[var(--lk-ink-2)]">
      {t("luchikey.mcp.securityResetHint")}
    </p>
  );
}
