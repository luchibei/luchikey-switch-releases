import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, LogIn, Plus, RefreshCw } from "lucide-react";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { relayAccountApi, type RelayApiKey } from "@/lib/api/relayAccount";
import { toast } from "@/lib/toast";
import type { RelayAppId } from "@/config/edition";
import { formatAppList } from "@/lib/luchikey/relay";
import { relayBaseUrlFor } from "@/lib/luchikey/keyTools";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { useApplyRelayKey } from "../useRelayActions";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  relayQueryKeys,
  useRelayGroups,
  useRelayKeys,
  useRelayKeysUsage,
} from "../account/queries";
import { CreateKeyDialog } from "./CreateKeyDialog";
import { takeCreateKeyRequest } from "./createKeyIntent";
import { KeyRow } from "./KeyRow";
import { toolsUsingKey, useToolKeys } from "./useToolKeys";

/** API Key 页：列表、新建、用于工具、复制、删除。 */
export function KeysPage() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { signedIn, openLogin, reportError } = useRelayAccount();
  const openConsole = useOpenRelayConsole();
  const applyKey = useApplyRelayKey();
  const keysQuery = useRelayKeys();
  const groupsQuery = useRelayGroups();
  const keys = useMemo(() => keysQuery.data ?? [], [keysQuery.data]);
  const groups = useMemo(() => groupsQuery.data ?? [], [groupsQuery.data]);
  const usageQuery = useRelayKeysUsage(keys.map((key) => key.id));
  const toolKeys = useToolKeys();
  const [createOpen, setCreateOpen] = useState(false);
  const [applying, setApplying] = useState<{
    id: number;
    app: RelayAppId;
  } | null>(null);
  const [deleting, setDeleting] = useState<RelayApiKey | null>(null);
  const [deletePending, setDeletePending] = useState(false);

  // 首页点「新建 Key」过来的：直接打开新建对话框
  useEffect(() => {
    if (signedIn && takeCreateKeyRequest()) setCreateOpen(true);
  }, [signedIn]);

  const usageById = useMemo(
    () => new Map((usageQuery.data ?? []).map((item) => [item.apiKeyId, item])),
    [usageQuery.data],
  );

  const refreshAll = async () => {
    await queryClient.invalidateQueries({ queryKey: relayQueryKeys.keys });
    await queryClient.invalidateQueries({ queryKey: relayQueryKeys.dashboard });
  };

  const applyKeyTo = async (key: RelayApiKey, app: RelayAppId) => {
    setApplying({ id: key.id, app });
    try {
      await applyKey({
        apiKey: key.key,
        apps: [app],
        baseUrl: relayBaseUrlFor(key, groups),
      });
    } finally {
      setApplying(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeletePending(true);
    try {
      await relayAccountApi.deleteKey(deleting.id);
      toast.success(t("luchikey.keys.deleted", { name: deleting.name }));
      setDeleting(null);
      await refreshAll();
    } catch (error) {
      toast.error(
        t("luchikey.keys.deleteFailed", { error: relayErrorMessage(t, error) }),
      );
      reportError(error);
    } finally {
      setDeletePending(false);
    }
  };

  const deletingInUse = deleting ? toolsUsingKey(toolKeys, deleting.key) : [];

  return (
    <>
      <AppPageHeader
        icon={<KeyRound className="h-5 w-5" strokeWidth={1.5} />}
        title={t("luchikey.keys.title")}
        actions={
          signedIn ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                disabled={keysQuery.isFetching}
                onClick={() => void keysQuery.refetch()}
              >
                <RefreshCw
                  className={cn(
                    "me-1.5 h-3.5 w-3.5",
                    keysQuery.isFetching && "animate-spin",
                  )}
                />
                {t("luchikey.keys.refresh")}
              </Button>
              <Button
                size="sm"
                className="lk-primary-button"
                disabled={!groupsQuery.data}
                onClick={() => setCreateOpen(true)}
              >
                <Plus className="me-1 h-4 w-4" />
                {t("luchikey.keys.create")}
              </Button>
            </>
          ) : undefined
        }
      />
      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="mx-auto flex max-w-[1080px] flex-col gap-3 px-6 pb-10 pt-5">
          {!signedIn ? (
            <section className="lk-card flex flex-wrap items-center justify-between gap-4 p-6">
              <p className="text-body text-fg-2">
                {t("luchikey.home.signedOutTitle")}
              </p>
              <Button
                className="lk-primary-button rounded-xl"
                onClick={openLogin}
              >
                <LogIn className="me-1.5 h-4 w-4" />
                {t("luchikey.home.signIn")}
              </Button>
            </section>
          ) : keysQuery.isLoading ? (
            [0, 1, 2].map((item) => (
              <div key={item} className="lk-card h-[140px] animate-pulse" />
            ))
          ) : keysQuery.isError && keys.length === 0 ? (
            <section className="lk-card flex items-center justify-between gap-3 p-6 text-body text-fg-2">
              <span>
                {t("luchikey.keys.loadFailed", {
                  error: relayErrorMessage(t, keysQuery.error),
                })}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void keysQuery.refetch()}
              >
                {t("luchikey.home.retry")}
              </Button>
            </section>
          ) : keys.length === 0 ? (
            <section className="lk-card flex flex-col items-center gap-2 p-10 text-center">
              <KeyRound className="h-8 w-8 text-fg-3" aria-hidden />
              <h2 className="text-section font-semibold text-fg-1">
                {t("luchikey.keys.empty")}
              </h2>
              <p className="text-body text-fg-3">
                {t("luchikey.keys.emptyHint")}
              </p>
              <Button
                className="lk-primary-button mt-2 rounded-xl"
                disabled={!groupsQuery.data}
                onClick={() => setCreateOpen(true)}
              >
                <Plus className="me-1 h-4 w-4" />
                {t("luchikey.keys.create")}
              </Button>
            </section>
          ) : (
            <>
              <p className="px-1 text-caption text-fg-3">
                {t("luchikey.keys.subtitle")}
              </p>
              {keys.map((key) => (
                <KeyRow
                  key={key.id}
                  apiKey={key}
                  groups={groups}
                  usage={usageById.get(key.id)}
                  inUseBy={toolsUsingKey(toolKeys, key.key)}
                  applying={applying?.id === key.id ? applying.app : null}
                  onUseFor={(app) => void applyKeyTo(key, app)}
                  onDelete={() => setDeleting(key)}
                  onEditInConsole={() => void openConsole("keys")}
                />
              ))}
            </>
          )}
        </div>
      </div>

      {signedIn && (
        <CreateKeyDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          groups={groups}
          onCreated={() => void refreshAll()}
        />
      )}

      <ConfirmDialog
        isOpen={deleting !== null}
        title={t("luchikey.keys.deleteTitle", { name: deleting?.name ?? "" })}
        message={
          deletingInUse.length > 0
            ? `${t("luchikey.keys.deleteMessage")}\n\n${t(
                "luchikey.keys.deleteInUse",
                {
                  apps: formatAppList(
                    deletingInUse.map((app) => APP_DISPLAY_NAME[app]),
                    i18n.language,
                  ),
                },
              )}`
            : t("luchikey.keys.deleteMessage")
        }
        confirmText={t("luchikey.keys.deleteConfirm")}
        variant="destructive"
        pending={deletePending}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />
    </>
  );
}
