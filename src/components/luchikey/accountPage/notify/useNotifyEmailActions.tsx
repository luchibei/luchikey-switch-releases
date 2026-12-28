import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { isRelayError } from "@/lib/api/relayAccount";
import { notifyEmailApi } from "@/lib/api/relayProfile";
import {
  isSignedOutError,
  relayErrorMessage,
} from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../../account/RelayAccountProvider";
import {
  addPendingProfilePatch,
  captureProfileTarget,
  enqueueProfileWrite,
  isSameSessionTarget,
  isStaleProfileTargetError,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import {
  applyProfileChange,
  patchCachedProfile,
  rollbackProfileChange,
  stopProfileRefetch,
  withEmailDisabled,
  withoutEmail,
} from "./profileCache";

/** 列表在别处变过（网页上加满了、已经删掉了）：这边的列表过时了，重新查一次资料 */
const LIST_CHANGED_REASONS = new Set([
  "TOO_MANY_NOTIFY_EMAILS",
  "EMAIL_NOT_FOUND",
]);

/**
 * 通知邮箱的操作失败了：登录失效交给 `reportError`（回 null，界面回到未登录，不另外提示）；
 * 列表过时就重新查；其余回给用户看的原因。
 */
export function useNotifyFailure(): (error: unknown) => string | null {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  return (error) => {
    if (isStaleProfileTargetError(error)) return null;
    reportError(error);
    if (isSignedOutError(error)) return null;
    if (
      isRelayError(error) &&
      error.reason !== undefined &&
      LIST_CHANGED_REASONS.has(error.reason)
    ) {
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.profile });
    }
    return relayErrorMessage(t, error);
  };
}

/**
 * 一个已验证邮箱的开关（`disabled: true` 是先不给它发，不删）：和总开关一样先在缓存里拨过去，
 * 失败了把这一个拨回原位。
 */
export function useEmailToggle() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const fail = useNotifyFailure();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const toggle = async (email: string, disabled: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const target = captureProfileTarget(queryClient);
    const patch = withEmailDisabled(email, disabled);
    let pendingId: number | null = null;
    try {
      await stopProfileRefetch(queryClient);
      pendingId = addPendingProfilePatch(queryClient, target, patch);
      patchCachedProfile(queryClient, patch, target);
      await enqueueProfileWrite(
        queryClient,
        async () => {
          await stopProfileRefetch(queryClient);
          const updated = await notifyEmailApi.toggle(email, disabled);
          applyProfileChange(queryClient, updated, patch, target, pendingId);
        },
        target,
      );
    } catch (error) {
      rollbackProfileChange(
        queryClient,
        withEmailDisabled(email, !disabled),
        target,
        pendingId,
      );
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      const reason = fail(error);
      if (reason !== null) {
        toast.error(t("luchikey.notify.toggleFailed", { reason }));
      }
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  return { busy, toggle };
}

/** 移除一个通知邮箱（确认框里点了「移除」之后）：等网关说好了才从列表里拿掉 */
export function useEmailRemove() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const fail = useNotifyFailure();
  const [removing, setRemoving] = useState(false);
  const inFlight = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const remove = async (email: string): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRemoving(true);
    const target = captureProfileTarget(queryClient);
    try {
      await enqueueProfileWrite(
        queryClient,
        async () => {
          await stopProfileRefetch(queryClient);
          const updated = await notifyEmailApi.remove(email);
          applyProfileChange(queryClient, updated, withoutEmail(email), target);
        },
        target,
      );
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      toast.success(t("luchikey.notify.emails.removed", { email }));
    } catch (error) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      const reason = fail(error);
      if (reason !== null) {
        toast.error(t("luchikey.notify.emails.removeFailed", { reason }));
      }
    } finally {
      inFlight.current = false;
      if (mountedRef.current) setRemoving(false);
    }
  };

  return { removing, remove };
}
