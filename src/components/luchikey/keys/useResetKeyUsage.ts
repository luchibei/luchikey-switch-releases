import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { isRelayError, type RelayApiKey } from "@/lib/api/relayAccount";
import { keyEditApi } from "@/lib/api/relayKeyEdit";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";

export type ResetUsageKind = "quota" | "rate";

export interface ResetUsageTarget {
  apiKey: RelayApiKey;
  kind: ResetUsageKind;
}

export function useResetKeyUsage(onDone: () => void) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const [busy, setBusy] = useState(false);
  const inFlightRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const resetError = () => setError(null);

  const confirmReset = async (target: ResetUsageTarget) => {
    if (inFlightRef.current || busy) return;
    inFlightRef.current = true;
    setBusy(true);
    setError(null);
    const profile = captureProfileTarget(queryClient);
    const { apiKey, kind } = target;
    try {
      await keyEditApi.update(
        apiKey.id,
        kind === "quota" ? { resetQuota: true } : { resetRateLimitUsage: true },
      );
      if (!isSameSessionTarget(queryClient, profile)) return;
      toast.success(
        t(
          kind === "quota"
            ? "luchikey.keyTools.reset.quotaDone"
            : "luchikey.keyTools.reset.rateDone",
          { name: apiKey.name },
        ),
      );
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.keys });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.keyDetail(apiKey.id),
      });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.dashboard,
      });
      onDone();
    } catch (err) {
      if (!isSameSessionTarget(queryClient, profile)) return;
      if (isRelayError(err) && err.kind === "notFound") {
        toast.error(t("luchikey.keyTools.reset.notFound"));
        void queryClient.invalidateQueries({ queryKey: relayQueryKeys.keys });
        onDone();
        return;
      }
      setError(
        t("luchikey.keyTools.reset.failed", {
          error: relayErrorMessage(t, err),
        }),
      );
      reportError(err);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  };

  return { busy, error, resetError, confirmReset };
}
