import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import { keyEditApi } from "@/lib/api/relayKeyEdit";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";

export function useChangeKeyGroup(onDone: () => void) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const [busy, setBusy] = useState(false);
  const inFlightRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const clearError = () => setError(null);

  const changeGroup = async (
    apiKey: RelayApiKey,
    newGroupId: number,
    newGroupName: string,
  ) => {
    if (inFlightRef.current || busy) return;
    inFlightRef.current = true;
    setBusy(true);
    setError(null);
    const target = captureProfileTarget(queryClient);
    try {
      await keyEditApi.update(apiKey.id, {
        groupId: newGroupId,
        groupIds: [newGroupId],
      });
      if (!isSameSessionTarget(queryClient, target)) return;
      toast.success(
        t("luchikey.keyTools.groupQuick.done", {
          name: apiKey.name,
          group: newGroupName,
        }),
      );
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.keys });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.dashboard,
      });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.keyDetail(apiKey.id),
      });
      onDone();
    } catch (err) {
      if (!isSameSessionTarget(queryClient, target)) return;
      setError(
        t("luchikey.keyTools.groupQuick.failed", {
          error: relayErrorMessage(t, err),
        }),
      );
      reportError(err);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  };

  return { busy, error, clearError, changeGroup };
}
