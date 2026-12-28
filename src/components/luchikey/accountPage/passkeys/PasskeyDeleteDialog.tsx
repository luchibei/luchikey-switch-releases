import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  FIELD_LABEL_CLASS,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PasswordInput,
  PillButton,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { isRelayError } from "@/lib/api/relayAccount";
import { passkeysApi, type Passkey } from "@/lib/api/relayPasskeys";
import {
  isSignedOutError,
  relayErrorMessage,
} from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useRelayErrorReporter } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { FieldError } from "../notify/NoteParts";
import { ForgotCurrentPasswordLink } from "../profile/ForgotCurrentPasswordLink";
import { useOpenGeneration } from "../profile/dialogState";

/** 网关说是密码的问题：提示放在密码框下面 */
const PASSWORD_REASONS = new Set(["PASSWORD_INCORRECT", "PASSWORD_REQUIRED"]);

/** 删除的结果：close 是对话框该关了；password / failed 留在对话框里说原因 */
type DeleteOutcome =
  | { kind: "close" }
  | { kind: "busy" }
  | { kind: "password"; message: string }
  | { kind: "failed"; message: string };

interface PasskeyDeleteDialogProps {
  /** 要删的那一把；关的动画里还留着它，标题不会一下子变空 */
  passkey: Passkey | null;
  email?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * 删除通行密钥：要当前的登录密码（网关验证；走单独的命令，密码不经通用接口）。密码只在表单的
 * 状态里，对话框关掉就卸下。删除不影响这个应用的登录。
 */
export function PasskeyDeleteDialog({
  passkey,
  email,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: PasskeyDeleteDialogProps) {
  const { t } = useTranslation();
  const { deleting, remove } = useDeletePasskey();
  const generation = useOpenGeneration(open);
  const name = passkey ? passkey.name || t("luchikey.passkeys.unnamed") : "";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 删除的请求还没回来：不让 Esc 关掉（关了就看不到结果）
        if (!deleting) onOpenChange(next);
      }}
    >
      <DialogContent
        className={cn(NARROW_DIALOG_CLASS, "flex max-h-[90vh] flex-col")}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeading
          icon={Trash2}
          tone="amber"
          title={t("luchikey.passkeys.deleteTitle")}
          description={t("luchikey.passkeys.deleteDescription", { name })}
        />
        {passkey && (
          <DeleteForm
            key={generation}
            passkey={passkey}
            email={email}
            name={name}
            deleting={deleting}
            onDelete={remove}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DeleteForm({
  passkey,
  email,
  name,
  deleting,
  onDelete,
  onClose,
}: {
  passkey: Passkey;
  email?: string;
  name: string;
  deleting: boolean;
  onDelete: (
    passkey: Passkey,
    name: string,
    password: string,
  ) => Promise<DeleteOutcome>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ids = { password: useId(), error: useId() };
  const passwordInput = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // 密码不对：选中框里的字，直接重新输入就行
  const retypePassword = (message: string) => {
    setPasswordError(message);
    passwordInput.current?.focus();
    passwordInput.current?.select();
  };

  const submit = async () => {
    if (deleting) return;
    setFormError(null);
    if (password === "") {
      retypePassword(t("luchikey.accountErrors.passwordRequired"));
      return;
    }
    const outcome = await onDelete(passkey, name, password);
    if (outcome.kind === "close") {
      setPassword("");
      onClose();
    } else if (outcome.kind === "password") {
      retypePassword(outcome.message);
    } else if (outcome.kind === "failed") {
      setFormError(outcome.message);
    }
  };

  return (
    <form
      className="flex min-h-0 flex-auto flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {/* 窗口矮时只滚这一块：标题和底下的按钮一直看得见 */}
      <div className="min-h-0 flex-auto overflow-y-auto">
        <div className="flex flex-col gap-3 px-7 pb-1 pt-2">
          <p className="m-0 text-[13px] leading-[19px] text-[var(--lk-ink-2)]">
            {t("luchikey.passkeys.deleteHint")}
          </p>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.password} className={FIELD_LABEL_CLASS}>
              {t("luchikey.passkeys.passwordLabel")}
            </Label>
            <PasswordInput
              ref={passwordInput}
              id={ids.password}
              autoComplete="current-password"
              value={password}
              readOnly={deleting}
              aria-invalid={passwordError ? true : undefined}
              aria-describedby={passwordError ? ids.error : undefined}
              onValueChange={(value) => {
                setPassword(value);
                setPasswordError(null);
              }}
            />
            {passwordError && (
              <FieldError id={ids.error}>{passwordError}</FieldError>
            )}
            <ForgotCurrentPasswordLink email={email} disabled={deleting} />
          </div>
          {formError && <FormErrorAlert>{formError}</FormErrorAlert>}
        </div>
      </div>
      <DialogActions>
        <PillButton variant="muted" disabled={deleting} onClick={onClose}>
          {t("luchikey.passkeys.deleteCancel")}
        </PillButton>
        <PillButton
          type="submit"
          variant="danger"
          icon={Trash2}
          loading={deleting}
        >
          {t("luchikey.passkeys.deleteConfirm")}
        </PillButton>
      </DialogActions>
    </form>
  );
}

/**
 * 删除的请求。成功：先从缓存里拿掉（马上看得到），再按网关的重新查。这把已经在别处删掉了
 * （PASSKEY_NOT_FOUND）：重新查列表、说一声、关掉对话框。登录失效交给 `reportError`。
 */
function useDeletePasskey() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const [deleting, setDeleting] = useState(false);
  const inFlight = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshList = () =>
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.passkeys });

  const remove = async (
    passkey: Passkey,
    name: string,
    password: string,
  ): Promise<DeleteOutcome> => {
    if (inFlight.current) return { kind: "busy" };
    inFlight.current = true;
    setDeleting(true);
    const target = captureProfileTarget(queryClient);
    try {
      await passkeysApi.remove(passkey.id, password);
      if (!isSameSessionTarget(queryClient, target)) return { kind: "close" };
      queryClient.setQueryData<Passkey[]>(relayQueryKeys.passkeys, (list) =>
        list?.filter((item) => item.id !== passkey.id),
      );
      refreshList();
      toast.success(t("luchikey.passkeys.deleted", { name }));
      return { kind: "close" };
    } catch (error) {
      if (!isSameSessionTarget(queryClient, target)) return { kind: "close" };
      reportError(error);
      if (isSignedOutError(error)) return { kind: "close" };
      const reason = isRelayError(error) ? error.reason : undefined;
      if (reason === "PASSKEY_NOT_FOUND") {
        refreshList();
        toast.info(relayErrorMessage(t, error));
        return { kind: "close" };
      }
      if (reason !== undefined && PASSWORD_REASONS.has(reason)) {
        return { kind: "password", message: relayErrorMessage(t, error) };
      }
      return {
        kind: "failed",
        message: t("luchikey.passkeys.deleteFailed", {
          reason: relayErrorMessage(t, error),
        }),
      };
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setDeleting(false);
    }
  };

  return { deleting, remove };
}
