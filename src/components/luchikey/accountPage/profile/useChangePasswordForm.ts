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
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { useRelayAccountActions } from "../../account/RelayAccountProvider";
import {
  changePasswordProblems,
  type ChangePasswordProblems,
  type ChangePasswordValues,
} from "./accountRules";
import { attempt, type DialogControl } from "./dialogState";
import { isPasswordIncorrect } from "./serverErrors";

/*
 * 改密码表单的状态和动作。三个密码只在这里的状态里（不进缓存、不写日志、不进提示），对话框每次
 * 打开都是新的一份。本机检查出的问题第一次提交后才显示，之后边改边更新。
 */

export type ChangePasswordField = keyof ChangePasswordValues;

/** 出错时光标放到从上往下第一个有问题的框 */
const FIELD_ORDER: readonly ChangePasswordField[] = [
  "current",
  "next",
  "confirm",
];
const EMPTY_VALUES: ChangePasswordValues = {
  current: "",
  next: "",
  confirm: "",
};

const PROBLEM_KEYS = {
  current: { required: "luchikey.password.rules.currentRequired" },
  next: {
    required: "luchikey.password.rules.newRequired",
    tooShort: "luchikey.password.rules.tooShort",
    tooLong: "luchikey.password.rules.tooLong",
    sameAsCurrent: "luchikey.password.rules.sameAsCurrent",
  },
  confirm: {
    required: "luchikey.password.rules.confirmRequired",
    mismatch: "luchikey.password.rules.mismatch",
  },
} as const;

function problemMessages(
  t: TFunction,
  problems: ChangePasswordProblems,
): Record<ChangePasswordField, string | null> {
  return {
    current: problems.current && t(PROBLEM_KEYS.current[problems.current]),
    next: problems.next && t(PROBLEM_KEYS.next[problems.next]),
    confirm: problems.confirm && t(PROBLEM_KEYS.confirm[problems.confirm]),
  };
}

/**
 * @param email 改好以后登录页上预先填好的邮箱
 */
export function useChangePasswordForm(email: string, control: DialogControl) {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const { endSession, reportError } = useRelayAccountActions();
  const refs: Record<ChangePasswordField, RefObject<HTMLInputElement>> = {
    current: useRef<HTMLInputElement>(null),
    next: useRef<HTMLInputElement>(null),
    confirm: useRef<HTMLInputElement>(null),
  };
  const [values, setValues] = useState(EMPTY_VALUES);
  const [showProblems, setShowProblems] = useState(false);
  // 网关说当前密码不对：写在当前密码那一格；别的错写在表单底下
  const [wrongCurrent, setWrongCurrent] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  // 按钮要等下一次渲染才变灰：连点、连按回车在那之前也只发一次
  const inFlight = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const problems = changePasswordProblems(values);
  const local = problemMessages(t, problems);
  const shown = (field: ChangePasswordField) =>
    showProblems ? local[field] : null;

  const update = (field: ChangePasswordField, value: string) => {
    setValues((previous) => ({ ...previous, [field]: value }));
    if (field === "current") setWrongCurrent(null);
    setFormError(null);
  };

  const focusField = (field: ChangePasswordField) => {
    refs[field].current?.focus();
    refs[field].current?.select();
  };

  const showFailure = (error: unknown) => {
    reportError(error);
    const message = relayErrorMessage(t, error);
    if (isPasswordIncorrect(error)) {
      setWrongCurrent(message);
      focusField("current");
    } else {
      setFormError(message);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (control.busy || inFlight.current) return;
    const invalid = FIELD_ORDER.find((field) => problems[field] !== null);
    if (invalid) {
      setShowProblems(true);
      focusField(invalid);
      return;
    }
    setWrongCurrent(null);
    setFormError(null);
    const sessionTarget = queryClient
      ? captureProfileTarget(queryClient)
      : null;
    inFlight.current = true;
    control.onBusyChange(true);
    const result = await attempt(() =>
      relayAccountApi.changePassword({
        oldPassword: values.current,
        newPassword: values.next,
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
      if (mountedRef.current) showFailure(result.error);
      return;
    }
    if (mountedRef.current) control.onClose();
    // 网关已经作废了所有登录（后端也忘掉了会话）：回到登录页，说明为什么、邮箱填好
    if (result.value.signedOut) {
      await endSession({ kind: "passwordChanged", email });
    } else {
      void queryClient?.invalidateQueries({
        queryKey: relayQueryKeys.mcpGrants,
      });
      toast.success(t("luchikey.password.changed"));
    }
  };

  const errors: Record<ChangePasswordField, string | null> = {
    current: wrongCurrent ?? shown("current"),
    next: shown("next"),
    confirm: shown("confirm"),
  };

  return { values, refs, errors, formError, update, submit };
}
