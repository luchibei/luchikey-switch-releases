import {
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { QueryClientContext } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { relayAccountApi } from "@/lib/api/relayAccount";
import {
  EMAIL_CODE_COOLDOWN_SECONDS,
  emailBindingApi,
} from "@/lib/api/relayProfile";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { useRelayAccountActions } from "../../account/RelayAccountProvider";
import {
  codeProblem,
  confirmProblem,
  emailProblem,
  newPasswordProblem,
  normalizeEmail,
  type ConfirmProblem,
  type EmailProblem,
  type NewPasswordProblem,
} from "./accountRules";
import { attempt, type DialogControl } from "./dialogState";
import { bindEmailBurnsCode, bindEmailErrorField } from "./serverErrors";

/*
 * 绑定 / 更换登录邮箱的表单状态和动作：新邮箱、发到新邮箱的验证码、密码（换邮箱时是当前密码，
 * 第一次绑定时是新设的密码，再输一次）。密码、验证码只在这里的状态里，对话框每次打开都是新的一份。
 */

export type BindField = "email" | "code" | "password" | "confirm";
export interface BindValues {
  email: string;
  code: string;
  password: string;
  confirm: string;
}
export type BindErrors = Record<BindField | "form", string | null>;

export interface BindMode {
  /** 现在的登录邮箱（换邮箱时新邮箱不能和它一样） */
  currentEmail: string;
  /** 第三方登录注册、还没有真的邮箱：这次设的密码就是登录密码 */
  firstBind: boolean;
}

/** 出错时光标放到从上往下第一个有问题的框 */
const FIELD_ORDER: readonly BindField[] = [
  "email",
  "code",
  "password",
  "confirm",
];
const EMPTY_VALUES: BindValues = {
  email: "",
  code: "",
  password: "",
  confirm: "",
};
const NO_ERRORS: BindErrors = {
  email: null,
  code: null,
  password: null,
  confirm: null,
  form: null,
};

const EMAIL_KEYS: Record<EmailProblem, string> = {
  required: "luchikey.loginEmail.errors.emailRequired",
  invalid: "luchikey.loginEmail.errors.emailInvalid",
  same: "luchikey.loginEmail.errors.emailSame",
};
const NEW_PASSWORD_KEYS: Record<NewPasswordProblem, string> = {
  required: "luchikey.loginEmail.errors.setPasswordRequired",
  tooShort: "luchikey.password.rules.tooShort",
  tooLong: "luchikey.password.rules.tooLong",
};
const CONFIRM_KEYS: Record<ConfirmProblem, string> = {
  required: "luchikey.password.rules.confirmRequired",
  mismatch: "luchikey.password.rules.mismatch",
};

/** 本机检查出的问题（没问题是 null） */
function localErrors(
  t: TFunction,
  values: BindValues,
  mode: BindMode,
): Record<BindField, string | null> {
  const email = emailProblem(
    values.email,
    mode.firstBind ? null : mode.currentEmail,
  );
  const code = codeProblem(values.code);
  const newPassword = mode.firstBind
    ? newPasswordProblem(values.password)
    : null;
  const confirm = mode.firstBind
    ? confirmProblem(values.password, values.confirm)
    : null;
  const currentMissing = !mode.firstBind && values.password === "";
  return {
    email: email && t(EMAIL_KEYS[email]),
    code: code && t("luchikey.loginEmail.errors.codeRequired"),
    password: currentMissing
      ? t("luchikey.loginEmail.errors.passwordRequired")
      : newPassword && t(NEW_PASSWORD_KEYS[newPassword]),
    confirm: confirm && t(CONFIRM_KEYS[confirm]),
  };
}

/**
 * 显示哪些错：网关的错优先；本机的第一次提交后才显示。「和现在的登录邮箱一样」马上就说
 * （不然「发送验证码」是灰的，用户不知道为什么）。
 */
function shownErrors(
  server: BindErrors,
  local: Record<BindField, string | null>,
  showProblems: boolean,
  emailSame: boolean,
): BindErrors {
  const pick = (field: BindField) =>
    server[field] ?? (showProblems ? local[field] : null);
  return {
    email: server.email ?? (showProblems || emailSame ? local.email : null),
    code: pick("code"),
    password: pick("password"),
    confirm: pick("confirm"),
    form: server.form,
  };
}

export function useLoginEmailForm(mode: BindMode, control: DialogControl) {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const { endSession, reportError } = useRelayAccountActions();
  const refs: Record<BindField, RefObject<HTMLInputElement>> = {
    email: useRef<HTMLInputElement>(null),
    code: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
    confirm: useRef<HTMLInputElement>(null),
  };
  const [values, setValues] = useState(EMPTY_VALUES);
  const [server, setServer] = useState(NO_ERRORS);
  const [showProblems, setShowProblems] = useState(false);
  // 最近一次验证码发到了哪个邮箱（转成小写）：邮箱改了，「已发到……」就不再显示
  const [sentTo, setSentTo] = useState<string | null>(null);
  // 按钮要等下一次渲染才变灰：连点、连按回车在那之前也只发一次
  const inFlight = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const emailRef = useRef(values.email);
  emailRef.current = values.email;

  const local = localErrors(t, values, mode);
  const emailKey = normalizeEmail(values.email);
  const emailSame =
    emailProblem(values.email, mode.firstBind ? null : mode.currentEmail) ===
    "same";

  const focusField = (field: BindField) => {
    refs[field].current?.focus();
    refs[field].current?.select();
  };

  const update = (field: BindField, value: string) => {
    if (field === "email") {
      emailRef.current = value;
    }
    setValues((previous) => ({ ...previous, [field]: value }));
    setServer((previous) => ({ ...previous, [field]: null, form: null }));
  };

  const lastSendTargetRef = useRef<ReturnType<
    typeof captureProfileTarget
  > | null>(null);

  /** 给新邮箱发验证码：成功后光标去验证码框；出错由 `sendFailed` 说 */
  const sendCode = async (): Promise<number> => {
    const targetEmail = emailRef.current.trim();
    const sessionTarget = queryClient
      ? captureProfileTarget(queryClient)
      : null;
    lastSendTargetRef.current = sessionTarget;
    setServer((previous) => ({ ...previous, email: null, code: null }));
    await emailBindingApi.sendCode(targetEmail);
    if (
      !mountedRef.current ||
      (queryClient &&
        sessionTarget &&
        !isSameSessionTarget(queryClient, sessionTarget))
    ) {
      return EMAIL_CODE_COOLDOWN_SECONDS;
    }
    setSentTo(normalizeEmail(targetEmail));
    refs.code.current?.focus();
    return EMAIL_CODE_COOLDOWN_SECONDS;
  };

  /** 邮箱本身的问题（被占用、不允许……）写在邮箱下面，其余（太频繁、断网）写在验证码下面 */
  const sendFailed = (error: unknown) => {
    const sessionTarget = lastSendTargetRef.current;
    if (
      !mountedRef.current ||
      (queryClient &&
        sessionTarget &&
        !isSameSessionTarget(queryClient, sessionTarget))
    ) {
      return;
    }
    reportError(error);
    const field = bindEmailErrorField(error) === "email" ? "email" : "code";
    setServer((previous) => ({
      ...previous,
      [field]: relayErrorMessage(t, error),
    }));
    focusField(field);
  };

  /** 验证码输满了：还没填密码就把光标移过去 */
  const codeComplete = () => {
    if (values.password === "") refs.password.current?.focus();
  };

  const bindFailed = (error: unknown) => {
    reportError(error);
    const field = bindEmailErrorField(error);
    const burned = bindEmailBurnsCode(error);
    const codeNote =
      burned && field !== "code" ? t("luchikey.loginEmail.codeUsedUp") : null;
    setServer({
      ...NO_ERRORS,
      code: codeNote,
      [field]: relayErrorMessage(t, error),
    });
    if (burned) {
      setValues((previous) => ({ ...previous, code: "" }));
      setSentTo(null);
    }
    if (field !== "form") focusField(field);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (control.busy || inFlight.current) return;
    const invalid = FIELD_ORDER.find((field) => local[field] !== null);
    if (invalid) {
      setShowProblems(true);
      focusField(invalid);
      return;
    }
    const email = values.email.trim();
    const sessionTarget = queryClient
      ? captureProfileTarget(queryClient)
      : null;
    setServer(NO_ERRORS);
    inFlight.current = true;
    control.onBusyChange(true);
    const result = await attempt(() =>
      relayAccountApi.bindEmail({
        email,
        verifyCode: values.code,
        password: values.password,
        firstBind: mode.firstBind,
      }),
    );
    inFlight.current = false;
    if (mountedRef.current) control.onBusyChange(false);
    if (
      queryClient &&
      sessionTarget &&
      !isSameSessionTarget(queryClient, sessionTarget)
    ) {
      return;
    }
    if (!result.ok) {
      if (mountedRef.current) bindFailed(result.error);
      return;
    }
    if (mountedRef.current) control.onClose();
    // 网关已经作废了所有登录：回到登录页，填好新邮箱（网关存的是小写）
    if (result.value.signedOut) {
      await endSession({
        kind: mode.firstBind ? "emailBound" : "emailChanged",
        email: normalizeEmail(email),
      });
    } else {
      void queryClient?.invalidateQueries({
        queryKey: relayQueryKeys.mcpGrants,
      });
      void queryClient?.invalidateQueries({ queryKey: relayQueryKeys.profile });
      void queryClient?.invalidateQueries({ queryKey: relayQueryKeys.status });
      toast.success(
        t(
          mode.firstBind
            ? "luchikey.loginEmail.bound"
            : "luchikey.loginEmail.changed",
        ),
      );
    }
  };

  return {
    values,
    refs,
    errors: shownErrors(server, local, showProblems, emailSame),
    /** 邮箱看着像样、和现在的不一样，才能发验证码 */
    canSend: local.email === null,
    /** 发送按钮按邮箱换 key：改成别的邮箱时倒计时从头来（网关的冷却是按邮箱算的） */
    sendKey: emailKey,
    sentStatus:
      sentTo !== null && sentTo === emailKey
        ? t("luchikey.loginEmail.codeSent", { email: values.email.trim() })
        : "",
    update,
    sendCode,
    sendFailed,
    codeComplete,
    submit,
  };
}

export type LoginEmailFormState = ReturnType<typeof useLoginEmailForm>;
