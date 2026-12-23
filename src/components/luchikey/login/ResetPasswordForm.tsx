import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { useMountedRef } from "@/hooks/useMountedRef";
import { ClipboardPaste, Send } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  PillButton,
} from "@/components/luchikey/kit";
import { isRelayError, relayAccountApi } from "@/lib/api/relayAccount";
import { parseResetLink } from "@/lib/api/relayAuthPublic";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { FieldNote } from "./FieldNotes";
import { FormAlert } from "./FormAlert";
import { NewPasswordFields } from "./NewPasswordFields";
import { passwordProblem } from "./authRules";
import { confirmMessage, passwordMessage } from "./authMessages";

interface ResetPasswordFormProps {
  /** 重设好了：回登录页，邮箱填好 */
  onDone: (email: string) => void;
  /** 链接失效了：回「找回密码」再发一封 */
  onResend: (email: string) => void;
  onBusyChange?: (busy: boolean) => void;
}

interface FormError {
  message: string;
  /** 链接过期、用过了或不是最新的一封：给「重新发送」 */
  tokenInvalid: boolean;
}

/**
 * 用邮件里的重设链接改密码：用户把整条链接粘进来，只认本站的链接（域名、路径、令牌格式都对），
 * 免得把令牌交给别人的网址。链接对了才出现新密码。令牌只在这个组件里，离开这一页就没了。
 */
export function ResetPasswordForm({
  onDone,
  onResend,
  onBusyChange,
}: ResetPasswordFormProps) {
  const { t } = useTranslation();
  const { status, showLoginNotice } = useRelayAccount();
  const ids = { link: useId(), linkNote: useId(), email: useId() };
  const [linkText, setLinkText] = useState("");
  const [linkChecked, setLinkChecked] = useState(false);
  const [pasteFailed, setPasteFailed] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<{ password?: string; confirm?: string }>(
    {},
  );
  const [formError, setFormError] = useState<FormError | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const mountedRef = useMountedRef();
  const focusPasswordNext = useRef(false);
  const linkRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  useEffect(
    () => () => {
      onBusyChange?.(false);
    },
    [onBusyChange],
  );

  useEffect(() => {
    onBusyChange?.(submitting);
  }, [submitting, onBusyChange]);

  const link = useMemo(
    () => parseResetLink(linkText, status?.host),
    [linkText, status?.host],
  );
  const linkInvalid = linkChecked && linkText.trim() !== "" && link === null;

  // 用「粘贴」按钮贴进来的链接对了：新密码框这时才出现，接着把光标放进去
  useEffect(() => {
    if (!link || !focusPasswordNext.current) return;
    focusPasswordNext.current = false;
    passwordRef.current?.focus();
  }, [link]);

  const changeLink = (text: string) => {
    focusPasswordNext.current = false;
    setLinkText(text);
    setFormError(null);
    setPasteFailed(false);
  };

  const paste = async () => {
    if (inFlight.current) return;
    let text: string;
    try {
      text = (await navigator.clipboard.readText()).trim();
    } catch {
      if (!mountedRef.current || inFlight.current) return;
      // 系统没给读剪贴板：让用户自己在框里粘贴
      setPasteFailed(true);
      linkRef.current?.focus();
      return;
    }
    if (!mountedRef.current || inFlight.current) return;
    changeLink(text);
    setLinkChecked(true);
    if (!parseResetLink(text, status?.host)) {
      // 不是本站的链接：光标回到链接框，读屏能读到为什么
      linkRef.current?.focus();
    } else if (passwordRef.current) {
      passwordRef.current.focus();
    } else {
      focusPasswordNext.current = true;
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setLinkChecked(true);
    if (!link || inFlight.current) return;
    const problems = {
      password: passwordMessage(t, passwordProblem(password)),
      confirm: confirmMessage(t, password, confirm),
    };
    setErrors(problems);
    if (problems.password || problems.confirm) {
      (problems.password ? passwordRef : confirmRef).current?.focus();
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    setFormError(null);
    try {
      await relayAccountApi.resetPassword({
        email: link.email,
        token: link.token,
        newPassword: password,
      });
      if (!mountedRef.current) return;
      showLoginNotice({ kind: "passwordReset", email: link.email });
      onDone(link.email);
    } catch (error) {
      if (!mountedRef.current) return;
      setFormError({
        message: relayErrorMessage(t, error),
        tokenInvalid:
          isRelayError(error) && error.reason === "INVALID_RESET_TOKEN",
      });
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.link} className={FIELD_LABEL_CLASS}>
          {t("luchikey.auth.reset.link")}
        </Label>
        <div className="flex gap-2">
          <Input
            ref={linkRef}
            id={ids.link}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            disabled={submitting}
            className={cn(FIELD_CLASS, "min-w-0 flex-1")}
            placeholder={t("luchikey.auth.reset.linkPlaceholder")}
            value={linkText}
            aria-invalid={linkInvalid ? true : undefined}
            aria-describedby={
              linkInvalid || pasteFailed ? ids.linkNote : undefined
            }
            onChange={(event) => changeLink(event.target.value)}
            onPaste={() => setLinkChecked(true)}
            onBlur={() => setLinkChecked(true)}
          />
          <PillButton
            variant="soft"
            icon={ClipboardPaste}
            className="h-10"
            disabled={submitting}
            onClick={() => void paste()}
          >
            {t("luchikey.auth.reset.paste")}
          </PillButton>
        </div>
        <div aria-live="polite" className="empty:hidden">
          {linkInvalid ? (
            <FieldNote id={ids.linkNote} tone="error">
              {t("luchikey.auth.reset.linkInvalid")}
            </FieldNote>
          ) : pasteFailed ? (
            <FieldNote id={ids.linkNote}>
              {t("luchikey.auth.reset.pasteFailed")}
            </FieldNote>
          ) : null}
        </div>
      </div>

      {link && (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.email} className={FIELD_LABEL_CLASS}>
              {t("luchikey.auth.reset.email")}
            </Label>
            {/* 邮箱跟着链接走，不能改；标成 username，密码管理器知道新密码是哪个账号的 */}
            <Input
              id={ids.email}
              readOnly
              autoComplete="username"
              className={cn(FIELD_CLASS, "text-[var(--lk-ink-2)]")}
              value={link.email}
            />
          </div>
          <NewPasswordFields
            password={password}
            confirm={confirm}
            onPasswordChange={(value) => {
              setPassword(value);
              setErrors((current) => ({ ...current, password: undefined }));
            }}
            onConfirmChange={(value) => {
              setConfirm(value);
              setErrors((current) => ({ ...current, confirm: undefined }));
            }}
            passwordLabel={t("luchikey.auth.reset.newPassword")}
            confirmLabel={t("luchikey.auth.reset.confirmPassword")}
            confirmPlaceholder={t("luchikey.auth.reset.confirmPlaceholder")}
            passwordError={errors.password}
            confirmError={errors.confirm}
            passwordRef={passwordRef}
            confirmRef={confirmRef}
            disabled={submitting}
          />
          <FieldNote>{t("luchikey.auth.reset.signOutHint")}</FieldNote>
        </>
      )}

      {formError && (
        <FormAlert
          contact={{
            topic: t("luchikey.contact.topics.forgot"),
            detail: formError.message,
          }}
        >
          {formError.message}
        </FormAlert>
      )}
      {formError?.tokenInvalid && link && (
        <PillButton
          variant="soft"
          icon={Send}
          className="self-start"
          disabled={submitting}
          onClick={() => onResend(link.email)}
        >
          {t("luchikey.auth.reset.resend")}
        </PillButton>
      )}

      {link && (
        <PillButton
          type="submit"
          size="lg"
          fullWidth
          className="mt-1"
          loading={submitting}
        >
          {submitting
            ? t("luchikey.auth.reset.submitting")
            : t("luchikey.auth.reset.submit")}
        </PillButton>
      )}
    </form>
  );
}
