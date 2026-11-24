import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  relayQueryKeys,
  useRelayGroups,
  useRelayKeys,
  useRelayKeysUsage,
} from "../account/queries";
import { CreateKeyDialog } from "./CreateKeyDialog";
import {
  subscribeCreateKeyRequest,
  takeCreateKeyRequest,
} from "./createKeyIntent";
import { DeleteKeyDialog } from "./DeleteKeyDialog";
import { KeyList } from "./KeyList";
import { KeysHeader } from "./KeysHeader";
import {
  KeysEmpty,
  KeysLoadError,
  KeysLoading,
  KeysSignedOut,
} from "./KeysPageStates";
import { useApplyKeyTo } from "./useApplyKeyTo";
import { useCompactRows } from "./useCompactRows";
import { toolsUsingKey, useToolKeys } from "./useToolKeys";

/** API Key 页（风格 D）：白纸页头 + 一张张 Key 卡；新建、用于工具、复制、删除。 */
export function KeysPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { loading, signedIn, openLogin } = useRelayAccount();
  const openConsole = useOpenRelayConsole();
  const keysQuery = useRelayKeys();
  const groupsQuery = useRelayGroups();
  const keys = useMemo(() => keysQuery.data ?? [], [keysQuery.data]);
  const groups = useMemo(() => groupsQuery.data ?? [], [groupsQuery.data]);
  const usageQuery = useRelayKeysUsage(keys.map((key) => key.id));
  const toolKeys = useToolKeys();
  const { applying, applyKeyTo } = useApplyKeyTo(groups);
  const [listRef, compact] = useCompactRows<HTMLDivElement>();
  const [createOpen, setCreateOpen] = useState(false);
  const [deleting, setDeleting] = useState<RelayApiKey | null>(null);
  const canCreate = Boolean(groupsQuery.data);
  // 分组取不到（出错、也没有上次的）：别处点了「新建 Key」也不弹对话框（选不了分组），
  // 页面上那条「分组没加载出来」带着重试
  const groupsUnavailable = groupsQuery.isError && !groupsQuery.data;
  const groupsUnavailableRef = useRef(groupsUnavailable);
  useEffect(() => {
    groupsUnavailableRef.current = groupsUnavailable;
  }, [groupsUnavailable]);

  // 别处点了「新建 Key」：进页面（或刚登录）时看一次；页面已经开着时由订阅马上收到
  useEffect(() => {
    if (!signedIn) return;
    const openIfRequested = () => {
      if (takeCreateKeyRequest() && !groupsUnavailableRef.current) {
        setCreateOpen(true);
      }
    };
    openIfRequested();
    return subscribeCreateKeyRequest(openIfRequested);
  }, [signedIn]);

  const usageById = useMemo(
    () => new Map((usageQuery.data ?? []).map((item) => [item.apiKeyId, item])),
    [usageQuery.data],
  );

  // 新建、删除之后：Key 列表和首页的 Key 计数都要重新取
  const refreshAll = async () => {
    await queryClient.invalidateQueries({ queryKey: relayQueryKeys.keys });
    await queryClient.invalidateQueries({ queryKey: relayQueryKeys.dashboard });
  };

  const refreshList = () => {
    void keysQuery.refetch();
    // 分组也重取：分组没取到时「新建 Key」是灰的，刷新要能把它救回来
    void groupsQuery.refetch();
    // 没有 Key 时花费查询是关着的，refetch 会无视开关去查
    if (keys.length > 0) void usageQuery.refetch();
  };

  const openCreate = () => setCreateOpen(true);
  // 分组取不到：说清楚为什么「新建 Key」点不了，给重试（Key 列表照常显示）
  const groupsProblem =
    signedIn && groupsUnavailable ? (
      <div className="mb-3">
        <KeysLoadError
          message={t("luchikey.keys.groupsLoadFailed", {
            error: relayErrorMessage(t, groupsQuery.error),
          })}
          onRetry={() => void groupsQuery.refetch()}
        />
      </div>
    ) : null;
  const activeCount = keys.filter((key) => key.status === "active").length;

  const renderBody = () => {
    // 还在读本机记住的登录时先画轮廓：已登录的用户启动时不闪一下「登录后查看…」
    if (!signedIn) {
      return loading ? <KeysLoading /> : <KeysSignedOut onSignIn={openLogin} />;
    }
    if (keysQuery.isLoading) return <KeysLoading />;
    if (keysQuery.isError && keys.length === 0) {
      return (
        <KeysLoadError
          message={t("luchikey.keys.loadFailed", {
            error: relayErrorMessage(t, keysQuery.error),
          })}
          onRetry={() => void keysQuery.refetch()}
        />
      );
    }
    if (keys.length === 0) {
      return <KeysEmpty canCreate={canCreate} onCreate={openCreate} />;
    }
    return (
      <KeyList
        keys={keys}
        groups={groups}
        usageById={usageById}
        toolKeys={toolKeys}
        applying={applying}
        compact={compact}
        canCreate={canCreate}
        onCreate={openCreate}
        onUseFor={(key, app) => void applyKeyTo(key, app)}
        onDelete={setDeleting}
        onEditInConsole={() => void openConsole("keys")}
      />
    );
  };

  return (
    <>
      <KeysHeader
        signedIn={signedIn}
        summary={
          signedIn && keys.length > 0
            ? t("luchikey.keys.summary", {
                total: keys.length,
                active: activeCount,
              })
            : undefined
        }
        refreshing={keysQuery.isFetching}
        canCreate={canCreate}
        onRefresh={refreshList}
        onCreate={openCreate}
      />
      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        {/* 右边少留 8px：常显的滚动条槽占着（scroll-stable），看起来左右一样宽 */}
        <div
          ref={listRef}
          className="flex flex-col pb-8 pe-[22px] ps-[30px] pt-[18px]"
        >
          {groupsProblem}
          {renderBody()}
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

      <DeleteKeyDialog
        apiKey={deleting}
        inUseBy={deleting ? toolsUsingKey(toolKeys, deleting.key) : []}
        onClose={() => setDeleting(null)}
        onDeleted={() => void refreshAll()}
      />
    </>
  );
}
