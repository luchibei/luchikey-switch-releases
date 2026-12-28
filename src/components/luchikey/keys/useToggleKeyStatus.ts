import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import { keyEditApi } from "@/lib/api/relayKeyEdit";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";

/** Key 卡「更多操作」里的一键启用 / 停用（和编辑对话框同一个接口）；同时只改一把 */
export function useToggleKeyStatus(onDone: () => void) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const [busyId, setBusyId] = useState<number | null>(null);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setStatus = async (
    key: RelayApiKey,
    nextStatus: "active" | "inactive",
  ) => {
    if (busyRef.current || busyId !== null) return;
    busyRef.current = true;
    const activate = nextStatus === "active";
    setBusyId(key.id);
    const target = captureProfileTarget(queryClient);
    try {
      await keyEditApi.update(key.id, {
        status: nextStatus,
      });
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      toast.success(
        t(activate ? "luchikey.keyEdit.enabled" : "luchikey.keyEdit.disabled", {
          name: key.name,
        }),
      );
      onDone();
    } catch (error) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      toast.error(
        t("luchikey.keyEdit.toggleFailed", {
          error: relayErrorMessage(t, error),
        }),
      );
      reportError(error);
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusyId(null);
    }
  };

  const toggle = async (key: RelayApiKey) => {
    await setStatus(key, key.status !== "active" ? "active" : "inactive");
  };

  return { busyId, toggle, setStatus };
}
