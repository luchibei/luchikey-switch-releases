import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import { keyEditApi } from "@/lib/api/relayKeyEdit";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";

/** Key 卡「更多操作」里的一键启用 / 停用（和编辑对话框同一个接口）；同时只改一把 */
export function useToggleKeyStatus(onDone: () => void) {
  const { t } = useTranslation();
  const { reportError } = useRelayAccount();
  const [busyId, setBusyId] = useState<number | null>(null);
  const busyRef = useRef(false);

  const toggle = async (key: RelayApiKey) => {
    if (busyRef.current || busyId !== null) return;
    busyRef.current = true;
    const activate = key.status !== "active";
    setBusyId(key.id);
    try {
      await keyEditApi.update(key.id, {
        status: activate ? "active" : "inactive",
      });
      toast.success(
        t(activate ? "luchikey.keyEdit.enabled" : "luchikey.keyEdit.disabled", {
          name: key.name,
        }),
      );
      onDone();
    } catch (error) {
      toast.error(
        t("luchikey.keyEdit.toggleFailed", {
          error: relayErrorMessage(t, error),
        }),
      );
      reportError(error);
    } finally {
      busyRef.current = false;
      setBusyId(null);
    }
  };

  return { busyId, toggle };
}
