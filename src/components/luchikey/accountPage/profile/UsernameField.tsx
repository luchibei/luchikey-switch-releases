import { useId, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  isImeComposing,
} from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMountedRef } from "@/hooks/useMountedRef";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
  isStaleProfileTargetError,
} from "../../account/accountQueries";
import { usernameProblem, type UsernameProblem } from "./accountRules";
import { useProfileSave } from "./useProfileSave";

const PROBLEM_KEYS: Record<UsernameProblem, string> = {
  empty: "luchikey.profile.usernameEmpty",
  tooLong: "luchikey.profile.usernameTooLong",
};

/**
 * 用户名：直接在框里改，回车或点别处就保存（没改就不发），Esc 放弃。去掉两头空白后不能为空、
 * 不能超过网关的上限。保存中框是只读的、旁边转圈；保存好了弹一句，没保存上的原因写在框下面。
 */
export function UsernameField({ username }: { username: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const save = useProfileSave();
  const id = useId();
  const hintId = useId();
  const errorId = useId();
  // null：没在改，显示资料里的用户名（刷新、别处改了都跟着变）
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useMountedRef();

  const cancel = () => {
    setDraft(null);
    setError(null);
  };

  const commit = async () => {
    if (draft === null || inFlightRef.current) return;
    const name = draft.trim();
    if (name === username) {
      cancel();
      return;
    }
    const problem = usernameProblem(name);
    if (problem) {
      setError(t(PROBLEM_KEYS[problem]));
      return;
    }
    inFlightRef.current = true;
    setSaving(true);
    setError(null);
    const target = captureProfileTarget(queryClient);
    try {
      await save({ username: name }, { username: name }, target);
      if (!isSameSessionTarget(queryClient, target)) return;
      if (mountedRef.current) setDraft(null);
      toast.success(t("luchikey.profile.usernameSaved"));
    } catch (failure) {
      if (
        isStaleProfileTargetError(failure) ||
        !isSameSessionTarget(queryClient, target)
      ) {
        return;
      }
      if (mountedRef.current) {
        setError(
          t("luchikey.profile.usernameFailed", {
            error: relayErrorMessage(t, failure),
          }),
        );
      }
      reportError(failure);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void commit();
    } else if (event.key === "Escape" && draft !== null) {
      event.preventDefault();
      cancel();
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={id} className={FIELD_LABEL_CLASS}>
          {t("luchikey.profile.usernameLabel")}
        </Label>
        {saving && (
          <span
            role="status"
            className="flex items-center gap-1.5 text-[12px] leading-4 text-[var(--lk-ink-3)]"
          >
            <Loader2
              aria-hidden="true"
              className="lk-icon h-3.5 w-3.5 motion-safe:animate-spin"
            />
            {t("luchikey.profile.usernameSaving")}
          </span>
        )}
      </div>
      <Input
        id={id}
        value={draft ?? username}
        readOnly={saving}
        aria-busy={saving || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${errorId} ${hintId}` : hintId}
        autoComplete="nickname"
        placeholder={t("luchikey.profile.usernamePlaceholder")}
        className={FIELD_CLASS}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => void commit()}
      />
      {error && (
        <p
          id={errorId}
          role="alert"
          className="m-0 text-[12px] font-medium leading-4 text-[var(--lk-danger-fg)]"
        >
          {error}
        </p>
      )}
      <p
        id={hintId}
        className="m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]"
      >
        {t("luchikey.profile.usernameHint")}
      </p>
    </div>
  );
}
