import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { relayAccountApi, type RelayApiKey } from "@/lib/api/relayAccount";
import type { RelayAppId } from "@/config/edition";
import { toast } from "@/lib/toast";
import { formatAppList } from "@/lib/luchikey/relay";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { isStudioManagedKey } from "@/lib/luchikey/studioKeys";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";

interface DeleteKeyDialogProps {
  /** 要删的 Key；null 时对话框关着 */
  apiKey: RelayApiKey | null;
  /** 正在用这把 Key 的工具：有的话多一句提醒（删了它们的请求会失败） */
  inUseBy: readonly RelayAppId[];
  /** 本地配置尚未读完或读取失败的工具：提示可能也在使用 */
  unknownApps?: readonly RelayAppId[];
  onClose: () => void;
  /** 删掉之后（刷新列表） */
  onDeleted: () => void;
}

/** 「更多操作 → 删除」的确认：删了立即失效、不能恢复。删除失败时对话框留着，可以再试。 */
export function DeleteKeyDialog({
  apiKey,
  inUseBy,
  unknownApps = [],
  onClose,
  onDeleted,
}: DeleteKeyDialogProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const [pending, setPending] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const confirm = async () => {
    if (!apiKey || inFlightRef.current) return;
    inFlightRef.current = true;
    setPending(true);
    const target = captureProfileTarget(queryClient);
    try {
      await relayAccountApi.deleteKey(apiKey.id);
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      toast.success(t("luchikey.keys.deleted", { name: apiKey.name }));
      onClose();
      onDeleted();
    } catch (error) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      toast.error(
        t("luchikey.keys.deleteFailed", { error: relayErrorMessage(t, error) }),
      );
      reportError(error);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setPending(false);
    }
  };

  const parts = [t("luchikey.keys.deleteMessage")];
  if (apiKey && isStudioManagedKey(apiKey)) {
    parts.push(t("luchikey.studio.managedDeleteWarn"));
  }
  if (inUseBy.length > 0) {
    parts.push(
      t("luchikey.keys.deleteInUse", {
        apps: formatAppList(
          inUseBy.map((app) => APP_DISPLAY_NAME[app]),
          i18n.language,
        ),
      }),
    );
  }
  if (unknownApps.length > 0) {
    parts.push(
      t("luchikey.keyTools.bulk.deleteSingleUnknown", {
        apps: formatAppList(
          unknownApps.map((app) => APP_DISPLAY_NAME[app]),
          i18n.language,
        ),
      }),
    );
  }

  return (
    <ConfirmDialog
      isOpen={apiKey !== null}
      title={t("luchikey.keys.deleteTitle", { name: apiKey?.name ?? "" })}
      message={parts.join("\n\n")}
      confirmText={t("luchikey.keys.deleteConfirm")}
      variant="destructive"
      pending={pending}
      onConfirm={async () => {
        await confirm();
      }}
      onCancel={() => {
        if (!pending && !inFlightRef.current) onClose();
      }}
    />
  );
}
