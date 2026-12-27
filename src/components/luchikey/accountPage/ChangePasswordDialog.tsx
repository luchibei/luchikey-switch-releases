import { useContext, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { QueryClientContext } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { usePublicSettings } from "../account/queries";
import { passwordByteHint } from "../login/NewPasswordFields";
import { useOpenGeneration, type DialogControl } from "./profile/dialogState";
import { ForgotCurrentPasswordLink } from "./profile/ForgotCurrentPasswordLink";
import { DialogForm, NoticeBox, PasswordField } from "./profile/formParts";
import {
  useChangePasswordForm,
  type ChangePasswordField,
} from "./profile/useChangePasswordForm";

export interface ChangePasswordDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 改好以后登录页上预先填好的邮箱 */
  email: string;
  /** 关掉以后焦点去哪儿（行里的「修改密码」）；不给时 Radix 找不到触发器，焦点落到 body */
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * 改密码：当前密码、新密码、再输一次。提交之前就说清楚：改好后网页控制台、别的电脑和这个应用
 * 都要用新密码重新登录，已经配置到工具里的 API Key 照常能用。当前密码不对时提示写在那一格、
 * 对话框不关；改好后关掉对话框，回到登录页（邮箱预先填好）。
 * 请求回来之前关不掉、按钮转圈，同一次修改不会发两遍。
 */
export function ChangePasswordDialog({
  open,
  onOpenChange,
  email,
  onCloseAutoFocus,
}: ChangePasswordDialogProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const generation = useOpenGeneration(open);

  const requestOpenChange = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={requestOpenChange}>
      <DialogContent
        className={cn(NARROW_DIALOG_CLASS, "max-h-[90vh]")}
        data-testid="lk-change-password-dialog"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeading
          icon={KeyRound}
          title={t("luchikey.password.dialogTitle")}
          description={
            <>
              <span>{t("luchikey.password.dialogHint")}</span>
              <span className="sr-only"> {t("luchikey.password.notice")}</span>
            </>
          }
        />
        <ChangePasswordForm
          key={generation}
          email={email}
          busy={busy}
          onBusyChange={setBusy}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function ChangePasswordForm({
  email,
  ...control
}: DialogControl & { email: string }) {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const ids: Record<ChangePasswordField, string> = {
    current: useId(),
    next: useId(),
    confirm: useId(),
  };
  const form = useChangePasswordForm(email, control);
  const field = (name: ChangePasswordField) => ({
    id: ids[name],
    inputRef: form.refs[name],
    error: form.errors[name],
    value: form.values[name],
    readOnly: control.busy,
    onValueChange: (value: string) => form.update(name, value),
  });

  return (
    <DialogForm
      onSubmit={(event) => void form.submit(event)}
      actions={
        <DialogActions>
          <PillButton
            variant="muted"
            disabled={control.busy}
            onClick={control.onClose}
          >
            {t("luchikey.password.cancel")}
          </PillButton>
          <PillButton type="submit" icon={KeyRound} loading={control.busy}>
            {t("luchikey.password.submit")}
          </PillButton>
        </DialogActions>
      }
    >
      <NoticeBox tone="warn">
        <p className="m-0">{t("luchikey.password.notice")}</p>
        {queryClient && <McpSecurityResetHint />}
      </NoticeBox>
      <PasswordField
        {...field("current")}
        label={t("luchikey.password.current")}
        autoComplete="current-password"
      />
      <ForgotCurrentPasswordLink email={email} disabled={control.busy} />
      <PasswordField
        {...field("next")}
        label={t("luchikey.password.next")}
        hint={
          passwordByteHint(t, form.values.next)?.text ??
          t("luchikey.password.nextHint")
        }
        autoComplete="new-password"
      />
      <PasswordField
        {...field("confirm")}
        label={t("luchikey.password.confirm")}
        autoComplete="new-password"
      />
      {form.formError && <FormErrorAlert>{form.formError}</FormErrorAlert>}
    </DialogForm>
  );
}

function McpSecurityResetHint() {
  const { t } = useTranslation();
  const settings = usePublicSettings();
  if (!settings.data?.mcpEnabled) return null;
  return <p className="m-0 mt-1">{t("luchikey.mcp.securityResetHint")}</p>;
}
