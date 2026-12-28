import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { FIELD_CLASS, isImeComposing } from "@/components/luchikey/kit";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  MAX_PASSKEY_NAME_CHARS,
  passkeysApi,
  type Passkey,
} from "@/lib/api/relayPasskeys";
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

/** 改名的结果：close 是编辑框该关了（改好了，或者不用再改）；busy 是上一个请求还没回来 */
type RenameOutcome =
  | { kind: "close" }
  | { kind: "busy" }
  | { kind: "failed"; message: string };

/**
 * 就地改名：回车或离开输入框时保存（名字没变就直接关），Esc 放弃。名字最多 100 个字符
 * （网关超出的部分直接截掉，这里先拦住），去掉两头空格后不能为空。
 */
export function PasskeyNameEditor({
  passkey,
  onDone,
}: {
  passkey: Passkey;
  /** 编辑框关了；`returnFocus` 为真时（回车、Esc）把焦点还给铅笔按钮 */
  onDone: (returnFocus: boolean) => void;
}) {
  const { t } = useTranslation();
  const ids = { input: useId(), error: useId() };
  const [name, setName] = useState(passkey.name);
  const [error, setError] = useState<string | null>(null);
  const { saving, rename } = useRenamePasskey();
  // 已经关了（回车存好、按了 Esc）：之后卸下时的失焦不再存一次
  const closed = useRef(false);

  const close = (returnFocus: boolean) => {
    closed.current = true;
    onDone(returnFocus);
  };

  const commit = async (returnFocus: boolean) => {
    if (closed.current || saving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("luchikey.passkeys.nameRequired"));
      return;
    }
    if (trimmed === passkey.name) {
      close(returnFocus);
      return;
    }
    const outcome = await rename(passkey.id, trimmed);
    if (closed.current) return;
    if (outcome.kind === "close") close(returnFocus);
    else if (outcome.kind === "failed") setError(outcome.message);
  };

  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={ids.input} className="sr-only">
        {t("luchikey.passkeys.nameLabel")}
      </Label>
      <Input
        id={ids.input}
        autoFocus
        value={name}
        maxLength={MAX_PASSKEY_NAME_CHARS}
        className={cn(FIELD_CLASS, "h-9 text-[13.5px]")}
        readOnly={saving}
        aria-busy={saving || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? ids.error : undefined}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          setName(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            void commit(true);
          } else if (event.key === "Escape" && !saving) {
            // 请求已经发出去时不再放弃：等它回来（名字可能已经改了）
            event.preventDefault();
            close(true);
          }
        }}
        onBlur={() => void commit(false)}
      />
      {error && <FieldError id={ids.error}>{error}</FieldError>}
    </div>
  );
}

/**
 * 改名的请求：成功后先在缓存里换上新名字（马上看得到），再按网关的重新查；这把已经在别处删掉了
 * （PASSKEY_NOT_FOUND）就重新查列表、说一声；登录失效交给 `reportError`。
 */
function useRenamePasskey() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const rename = async (id: number, name: string): Promise<RenameOutcome> => {
    if (inFlight.current) return { kind: "busy" };
    inFlight.current = true;
    setSaving(true);
    const target = captureProfileTarget(queryClient);
    try {
      await passkeysApi.rename(id, name);
      if (!isSameSessionTarget(queryClient, target)) return { kind: "close" };
      queryClient.setQueryData<Passkey[]>(relayQueryKeys.passkeys, (list) =>
        list?.map((item) => (item.id === id ? { ...item, name } : item)),
      );
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.passkeys });
      return { kind: "close" };
    } catch (error) {
      if (!isSameSessionTarget(queryClient, target)) return { kind: "close" };
      reportError(error);
      if (isSignedOutError(error)) return { kind: "close" };
      if (isRelayError(error) && error.reason === "PASSKEY_NOT_FOUND") {
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.passkeys,
        });
        toast.info(relayErrorMessage(t, error));
        return { kind: "close" };
      }
      return {
        kind: "failed",
        message: t("luchikey.passkeys.renameFailed", {
          reason: relayErrorMessage(t, error),
        }),
      };
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  return { saving, rename };
}
