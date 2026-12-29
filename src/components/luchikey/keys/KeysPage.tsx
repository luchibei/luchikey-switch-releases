import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCw, WifiOff } from "lucide-react";
import { PillButton, isImeComposing } from "@/components/luchikey/kit";
import { navigateInApp } from "@/components/luchikey/appNavigation";
import { PaymentCenterContext } from "@/components/luchikey/wallet/payment/PaymentCenterContext";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { relayAccountApi, type RelayApiKey } from "@/lib/api/relayAccount";
import { keyConcurrencyApi } from "@/lib/api/relayKeyConcurrency";
import { keyEditApi } from "@/lib/api/relayKeyEdit";
import { keyGroups } from "@/lib/luchikey/keyTools";
import { formatAppList } from "@/lib/luchikey/relay";
import { focusKeyInUsage } from "@/lib/luchikey/usageFilters";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { isStudioManagedKey } from "@/lib/luchikey/studioKeys";
import { toast } from "@/lib/toast";
import { staleText } from "../account/staleText";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  relayQueryKeys,
  retryTransient,
  useRelayDashboard,
  useRelayGroups,
  useRelayKeys,
  useRelayKeysUsage,
} from "../account/queries";
import { useGroupRates } from "../account/pricingQueries";
import { relayPollInterval } from "../account/supportQueries";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { CreateKeyDialog } from "./CreateKeyDialog";
import {
  subscribeCreateKeyRequest,
  takeCreateKeyPayload,
} from "./createKeyIntent";
import {
  subscribeFocusKeyRequest,
  takeFocusKeyPayload,
  type FocusKeyIntentPayload,
} from "./focusKeyIntent";
import { DeleteKeyDialog } from "./DeleteKeyDialog";
import { BulkEditKeysDialog } from "./BulkEditKeysDialog";
import { formatBulkFailureLines, runBulk } from "./bulkKeyActions";
import { EditKeyDialog, type EditKeyFocusField } from "./EditKeyDialog";
import { KeyBulkBar } from "./KeyBulkBar";
import { KeyList } from "./KeyList";
import { effectiveKeyStatus } from "./keyListModel";
import { KeysToolbar } from "./KeysToolbar";
import { UseElsewhereDialog } from "./UseElsewhereDialog";
import { ResetKeyUsageDialog } from "./ResetKeyUsageDialog";
import { useKeyListView } from "./useKeyListView";
import { useKeySelection } from "./useKeySelection";
import { useKeyTests } from "./useKeyTests";
import type { KeyTestRepairAction } from "./keyTestModel";
import type { ResetUsageKind, ResetUsageTarget } from "./useResetKeyUsage";
import { KeyRiskNotices } from "./KeyRiskNotices";
import { useOpenKeyRisks } from "./keyRiskQuery";
import { KeyUsageDialog } from "./KeyUsageDialog";
import { KeysHeader } from "./KeysHeader";
import { requestPriceView } from "../prices/priceIntent";
import {
  KeysEmpty,
  KeysLoadError,
  KeysLoading,
  KeysSignedOut,
} from "./KeysPageStates";
import { useApplyKeyTo } from "./useApplyKeyTo";
import { useCompactRows } from "./useCompactRows";
import { toolsUsingKey, unreadyToolApps, useToolKeys } from "./useToolKeys";
import { useToggleKeyStatus } from "./useToggleKeyStatus";

interface KeysPageProps {
  /** 打开用量页（从一把 Key 的用量对话框「在用量页看明细」） */
  onOpenUsage?: () => void;
  /** 打开模型价格页（从一把 Key 的菜单「查看模型价格」） */
  onOpenPrices?: () => void;
}

/** API Key 页（风格 D）：白纸页头 + 一张张 Key 卡；新建、编辑、启停、用于工具、复制、删除、用量。 */
export function KeysPage({ onOpenUsage, onOpenPrices }: KeysPageProps = {}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const paymentCenter = useContext(PaymentCenterContext);
  const openTopUp = () => {
    if (paymentCenter) {
      paymentCenter.openTopUp();
    } else {
      navigateInApp("lkWallet");
    }
  };
  const { loading, signedIn, status, openLogin, reportError } =
    useRelayAccount();
  const userId = status?.user?.id ?? null;
  const currentOwner = signedIn ? userId : null;
  const lastOwnerRef = useRef<number | null>(currentOwner);
  const keysQuery = useRelayKeys();
  const groupsQuery = useRelayGroups();
  const groupRatesQuery = useGroupRates();
  const dashboardQuery = useRelayDashboard();
  const keys = useMemo(() => keysQuery.data ?? [], [keysQuery.data]);
  const keyIds = useMemo(() => keys.map((key) => key.id), [keys]);
  const groups = useMemo(() => groupsQuery.data ?? [], [groupsQuery.data]);
  const groupRates = groupRatesQuery.data;
  const usageQuery = useRelayKeysUsage(keyIds);
  const concurrencyQuery = useQuery({
    queryKey: relayQueryKeys.keysConcurrency(keyIds),
    queryFn: () => keyConcurrencyApi.list(keyIds),
    enabled: signedIn && keyIds.length > 0,
    staleTime: 15_000,
    refetchInterval: relayPollInterval(15_000),
    refetchIntervalInBackground: false,
    retry: retryTransient,
  });
  const toolKeys = useToolKeys();
  const unreadyApps = useMemo(() => unreadyToolApps(toolKeys), [toolKeys]);
  const unreadyAppNames = useMemo(
    () => unreadyApps.map((app) => APP_DISPLAY_NAME[app]),
    [unreadyApps],
  );
  // 风险提醒：页面级作为唯一轮询拥有者（顶部提醒卡与 Key 列表共享同一份缓存）
  const keyRisks = useOpenKeyRisks({ poll: true });
  const { applying, applyKeyTo } = useApplyKeyTo(groups);
  const [listRef, compact] = useCompactRows<HTMLDivElement>();
  const [createOpen, setCreateOpen] = useState(false);
  const [createInitialGroupId, setCreateInitialGroupId] = useState<
    number | null
  >(null);
  const [createInitialAllowedModels, setCreateInitialAllowedModels] = useState<
    readonly string[] | null
  >(null);
  const [pendingFocusIntent, setPendingFocusIntent] =
    useState<FocusKeyIntentPayload | null>(null);
  const [resettingTarget, setResettingTarget] = useState<{
    keyId: number;
    kind: ResetUsageKind;
  } | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  // 从「调整额度」「续期」打开编辑时直接聚焦的那一项
  const [editFocus, setEditFocus] = useState<EditKeyFocusField | null>(null);
  // 在其他软件中使用（Base URL、代码片段；新建后立即打开时列表可能还没刷新，用 fallback 兜底）
  const [elsewhereTarget, setElsewhereTarget] = useState<{
    id: number;
    fallback?: RelayApiKey;
  } | null>(null);
  const keyTests = useKeyTests(reportError);
  // 看哪把 Key 近 30 天的用量
  const [usageKeyId, setUsageKeyId] = useState<number | null>(null);
  // 停用一把正在用的 Key 之前先问一句
  const [disablingId, setDisablingId] = useState<number | null>(null);
  const keysById = useMemo(
    () => new Map(keys.map((key) => [key.id, key])),
    [keys],
  );
  const editing = editingId !== null ? (keysById.get(editingId) ?? null) : null;
  const deleting =
    deletingId !== null ? (keysById.get(deletingId) ?? null) : null;
  const usageKey =
    usageKeyId !== null ? (keysById.get(usageKeyId) ?? null) : null;
  const disabling =
    disablingId !== null ? (keysById.get(disablingId) ?? null) : null;
  const elsewhere = elsewhereTarget
    ? (keysById.get(elsewhereTarget.id) ?? elsewhereTarget.fallback ?? null)
    : null;
  const resetting: ResetUsageTarget | null = useMemo(() => {
    if (!resettingTarget) return null;
    const apiKey = keysById.get(resettingTarget.keyId);
    return apiKey ? { apiKey, kind: resettingTarget.kind } : null;
  }, [resettingTarget, keysById]);
  const canCreate = Boolean(groupsQuery.data);
  // 分组取不到（出错、也没有上次的）：别处点了「新建 Key」也不弹对话框（选不了分组），
  // 页面上那条「分组没加载出来」带着重试
  const groupsUnavailable = groupsQuery.isError && !groupsQuery.data;
  const groupsUnavailableRef = useRef(groupsUnavailable);
  useEffect(() => {
    groupsUnavailableRef.current = groupsUnavailable;
  }, [groupsUnavailable]);

  // 退出、登录失效或切换账号：关掉所有开着的弹窗并清掉编辑/删除目标与多选
  const resetSelectionRef = useRef<() => void>(() => {});
  useEffect(() => {
    const prevOwner = lastOwnerRef.current;
    lastOwnerRef.current = currentOwner;
    const switchedAccount = prevOwner !== null && prevOwner !== currentOwner;
    if (signedIn && !switchedAccount) return;
    setCreateOpen(false);
    setCreateInitialGroupId(null);
    setCreateInitialAllowedModels(null);
    setPendingFocusIntent(null);
    setDeletingId(null);
    setEditingId(null);
    setEditFocus(null);
    setElsewhereTarget(null);
    setUsageKeyId(null);
    setResettingTarget(null);
    setDisablingId(null);
    setBulkEditOpen(false);
    setBulkConfirm(null);
    setBulkFailures([]);
    resetSelectionRef.current();
    keyTests.reset();
  }, [signedIn, currentOwner, keyTests.reset]);

  // 别处点了「新建 Key」：进页面（或刚登录）时看一次；页面已经开着时由订阅马上收到
  useEffect(() => {
    if (!signedIn) return;
    const openIfRequested = () => {
      const payload = takeCreateKeyPayload();
      if (payload && !groupsUnavailableRef.current) {
        setCreateInitialGroupId(payload.groupId ?? null);
        setCreateInitialAllowedModels(payload.allowedModels ?? null);
        setCreateOpen(true);
      }
    };
    openIfRequested();
    return subscribeCreateKeyRequest(openIfRequested);
  }, [signedIn]);

  // 别处跳来定位某把 Key（如报错排查 CTA 或服务状态受损引导）
  useEffect(() => {
    if (!signedIn) return;
    const capture = () => {
      const payload = takeFocusKeyPayload();
      if (payload) setPendingFocusIntent(payload);
    };
    capture();
    return subscribeFocusKeyRequest(capture);
  }, [signedIn]);

  const usageById = useMemo(
    () => new Map((usageQuery.data ?? []).map((item) => [item.apiKeyId, item])),
    [usageQuery.data],
  );
  const isKeyInUse = useCallback(
    (key: RelayApiKey) => toolsUsingKey(toolKeys, key.key).length > 0,
    [toolKeys],
  );
  const listView = useKeyListView(keys, groups, usageById, isKeyInUse);
  const regularVisibleIds = useMemo(
    () =>
      listView.visible
        .filter((key) => !isStudioManagedKey(key))
        .map((key) => key.id),
    [listView.visible],
  );
  const regularVisibleIdSet = useMemo(
    () => new Set(regularVisibleIds),
    [regularVisibleIds],
  );
  const selection = useKeySelection(regularVisibleIds);
  resetSelectionRef.current = selection.exitSelectMode;
  const [bulkBusy, setBulkBusy] = useState(false);
  const bulkInFlightRef = useRef(false);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkConfirm, setBulkConfirm] = useState<"disable" | "delete" | null>(
    null,
  );
  const [bulkFailures, setBulkFailures] = useState<string[]>([]);

  // 工具条隐藏时退出多选，避免 Key 删到少于阈值后卡在多选模式
  useEffect(() => {
    if (!listView.showToolbar && selection.selecting) {
      selection.exitSelectMode();
    }
  }, [listView.showToolbar, selection.selecting, selection.exitSelectMode]);

  useEffect(() => {
    if (!selection.selecting) {
      setBulkFailures((prev) => (prev.length === 0 ? prev : []));
    }
  }, [selection.selecting]);

  useEffect(() => {
    if (!selection.selecting && bulkFailures.length === 0) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        isImeComposing({ nativeEvent: event })
      ) {
        return;
      }
      if (
        bulkBusy ||
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
        )
      ) {
        return;
      }
      if (bulkFailures.length > 0) {
        setBulkFailures([]);
      }
      if (selection.selecting) {
        selection.exitSelectMode();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    selection.selecting,
    selection.exitSelectMode,
    bulkBusy,
    bulkFailures.length,
  ]);

  const selectedKeys = useMemo(
    () =>
      keys.filter(
        (key) =>
          !isStudioManagedKey(key) &&
          regularVisibleIdSet.has(key.id) &&
          selection.selectedIds.has(key.id),
      ),
    [keys, regularVisibleIdSet, selection.selectedIds],
  );
  const selectedInUseApps = useMemo(() => {
    const apps = new Set<string>();
    for (const key of selectedKeys) {
      for (const app of toolsUsingKey(toolKeys, key.key)) {
        apps.add(APP_DISPLAY_NAME[app]);
      }
    }
    return [...apps];
  }, [selectedKeys, toolKeys]);

  const executeBulkAction = async (
    items: readonly RelayApiKey[],
    action: (key: RelayApiKey) => Promise<unknown>,
    clearConfirm = false,
  ) => {
    if (bulkInFlightRef.current || bulkBusy || items.length === 0) return;
    bulkInFlightRef.current = true;
    setBulkBusy(true);
    setBulkFailures([]);
    const profile = captureProfileTarget(queryClient);
    try {
      const result = await runBulk(items, action, reportError);
      if (clearConfirm) setBulkConfirm(null);
      if (!isSameSessionTarget(queryClient, profile)) return;

      void refreshAll();
      if (result.failed.length === 0 && result.skipped.length === 0) {
        toast.success(
          t("luchikey.keyTools.bulk.actionDone", {
            count: result.succeeded.length,
          }),
        );
        selection.exitSelectMode();
      } else {
        setBulkFailures(formatBulkFailureLines(t, result));
        toast.error(
          t("luchikey.keyTools.bulk.partialDone", {
            success: result.succeeded.length,
            failed: result.failed.length + result.skipped.length,
          }),
        );
        selection.retainOnly([
          ...result.failed.map((f) => f.item.id),
          ...result.skipped.map((k) => k.id),
        ]);
      }
    } finally {
      bulkInFlightRef.current = false;
      setBulkBusy(false);
    }
  };

  const runBulkStatus = (
    items: readonly RelayApiKey[],
    nextStatus: "active" | "inactive",
    clearConfirm = false,
  ) =>
    executeBulkAction(
      items,
      (key) => keyEditApi.update(key.id, { status: nextStatus }),
      clearConfirm,
    );

  const handleBulkEnable = () => {
    const now = Date.now();
    const skipped = selectedKeys.filter((key) => {
      const eff = effectiveKeyStatus(key, now);
      return eff === "quota_exhausted" || eff === "expired";
    });
    const skippedSet = new Set(skipped);
    const eligible = selectedKeys.filter((key) => !skippedSet.has(key));
    if (skipped.length > 0) {
      toast.info(
        t("luchikey.keyTools.bulk.enableSkipped", { n: skipped.length }),
      );
    }
    if (eligible.length === 0) return;
    void runBulkStatus(eligible, "active");
  };

  const handleBulkDisable = () => {
    if (selectedInUseApps.length > 0 || unreadyApps.length > 0) {
      setBulkConfirm("disable");
      return;
    }
    void runBulkStatus(selectedKeys, "inactive");
  };

  const runBulkDelete = () =>
    executeBulkAction(
      selectedKeys,
      (key) => relayAccountApi.deleteKey(key.id),
      true,
    );
  const openEdit = (
    key: RelayApiKey,
    focus: EditKeyFocusField | null = null,
  ) => {
    setEditFocus(focus);
    setEditingId(key.id);
  };

  useEffect(() => {
    if (!pendingFocusIntent || keys.length === 0) return;
    const target =
      (pendingFocusIntent.keyId !== undefined
        ? keysById.get(pendingFocusIntent.keyId)
        : undefined) ??
      (pendingFocusIntent.keyName
        ? keys.find((k) => k.name === pendingFocusIntent.keyName)
        : undefined);
    setPendingFocusIntent(null);
    if (!target) return;
    if (
      listView.filtering &&
      !listView.visible.some((item) => item.id === target.id)
    ) {
      listView.clearFilters();
    }
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-testid="lk-key-${target.id}"]`,
      );
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "center" });
      }
    });
    if (pendingFocusIntent.openEdit) {
      openEdit(target, pendingFocusIntent.focusField ?? null);
    }
  }, [pendingFocusIntent, keys, keysById, listView]);
  const concurrencyById = useMemo(
    () =>
      new Map(
        (concurrencyQuery.data?.items ?? []).map((item) => [item.id, item]),
      ),
    [concurrencyQuery.data?.items],
  );

  // 新建、删除、修改之后：Key 列表、首页 Key 计数与风险提醒都要重新取
  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: relayQueryKeys.keys }),
      queryClient.invalidateQueries({ queryKey: relayQueryKeys.dashboard }),
      queryClient.invalidateQueries({ queryKey: relayQueryKeys.keyRisks }),
    ]);
  };

  const {
    busyId: togglingId,
    toggle,
    setStatus: setKeyStatus,
  } = useToggleKeyStatus(() => void refreshAll());
  const toggleStatus = (key: RelayApiKey) => {
    const disablingKey = effectiveKeyStatus(key, Date.now()) === "active";
    if (
      disablingKey &&
      (toolsUsingKey(toolKeys, key.key).length > 0 ||
        unreadyApps.length > 0 ||
        isStudioManagedKey(key))
    ) {
      setDisablingId(key.id);
      return;
    }
    void toggle(key);
  };

  const refreshList = () => {
    void keysQuery.refetch();
    // 分组也重取：分组没取到时「新建 Key」是灰的，刷新要能把它救回来
    void groupsQuery.refetch();
    void groupRatesQuery.refetch();
    // 没有 Key 时花费查询是关着的，refetch 会无视开关去查
    if (keys.length > 0) {
      void usageQuery.refetch();
      void concurrencyQuery.refetch();
    }
    // 风险提醒也看一次（网关没有这项功能时只多一次 404，界面上什么都不显示）
    void keyRisks.query.refetch();
  };

  const openCreate = () => {
    setCreateInitialGroupId(null);
    setCreateInitialAllowedModels(null);
    setCreateOpen(true);
  };

  const handleTestRepair = (key: RelayApiKey, action: KeyTestRepairAction) => {
    switch (action) {
      case "enableKey":
        void setKeyStatus(key, "active");
        break;
      case "renewExpiry":
        openEdit(key, "expiry");
        break;
      case "switchGroup":
        openEdit(key, "group");
        break;
      case "editIp":
        openEdit(key, "ip");
        break;
      case "adjustQuota":
        openEdit(key, "quota");
        break;
      case "topUp":
        openTopUp();
        break;
      case "checkNetwork":
        navigateInApp("lkStatus");
        break;
    }
  };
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
  const activeCount = listView.counts.active;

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
    const keysStale =
      signedIn && keysQuery.isError && keys.length > 0
        ? staleText(t, keysQuery, i18n.language)
        : undefined;
    return (
      <div className="flex flex-col gap-3">
        {keysStale && (
          <div
            role="alert"
            className="lk-row flex flex-wrap items-center gap-3 px-4 py-3"
          >
            <WifiOff
              aria-hidden="true"
              className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-status-warn-fg)]"
            />
            <p className="m-0 min-w-0 flex-1 text-[13px] text-[var(--lk-ink-2)]">
              {keysStale}
            </p>
            <PillButton
              variant="outline"
              size="sm"
              icon={RotateCw}
              loading={keysQuery.isFetching}
              onClick={() => void keysQuery.refetch()}
            >
              {t("luchikey.home.retry")}
            </PillButton>
          </div>
        )}
        {listView.showToolbar && (
          <KeysToolbar
            query={listView.query}
            onQueryChange={listView.setQuery}
            groups={groups}
            groupId={listView.groupId}
            onGroupIdChange={listView.setGroupId}
            status={listView.status}
            onStatusChange={listView.setStatus}
            counts={listView.counts}
            sort={listView.sort}
            onSortChange={listView.setSort}
            showViewToggle={listView.showViewToggle}
            dense={listView.dense}
            onDenseChange={listView.setDense}
            total={keys.length}
            shown={listView.visible.length}
            filtering={listView.filtering}
            selecting={selection.selecting}
            onToggleSelect={selection.toggleSelectMode}
            visibleRegularCount={regularVisibleIds.length}
            selectedVisibleCount={
              regularVisibleIds.filter((id) => selection.selectedIds.has(id))
                .length
            }
            onToggleSelectAll={() =>
              selection.toggleAllVisible(regularVisibleIds)
            }
          />
        )}
        <KeyList
          keys={listView.visible}
          groups={groups}
          groupRates={groupRates}
          usageById={usageById}
          concurrencyById={concurrencyById}
          queuePolicy={concurrencyQuery.data?.queuePolicy}
          queuePolicyLoading={concurrencyQuery.isPending}
          queuePolicyError={concurrencyQuery.isError}
          toolKeys={toolKeys}
          applying={applying}
          compact={compact}
          canCreate={canCreate}
          onCreate={openCreate}
          onUseFor={(key, app) => void applyKeyTo(key, app)}
          onDelete={(key) => setDeletingId(key.id)}
          onEdit={(key) => openEdit(key)}
          onShowUsage={(key) => setUsageKeyId(key.id)}
          onShowPrices={
            onOpenPrices
              ? (key) => {
                  const matched = keyGroups(key, groups);
                  const groupIds =
                    matched.length > 0
                      ? matched.map((group) => group.id)
                      : key.groupIds && key.groupIds.length > 0
                        ? [...key.groupIds]
                        : key.groupId !== null
                          ? [key.groupId]
                          : [];
                  requestPriceView({
                    groupIds,
                    keyName: key.name,
                  });
                  onOpenPrices();
                }
              : undefined
          }
          onToggleStatus={toggleStatus}
          togglingId={togglingId}
          riskCounts={keyRisks.countsByKey}
          acknowledgedRiskCounts={keyRisks.acknowledgedCountsByKey}
          dense={listView.dense}
          filtering={listView.filtering}
          onClearFilters={listView.clearFilters}
          testStateOf={keyTests.stateOf}
          accountBalance={dashboardQuery.data?.availableBalance}
          onTest={(key) => void keyTests.run(key.id)}
          onDismissTest={(key) => keyTests.dismiss(key.id)}
          onTestRepair={handleTestRepair}
          onUseElsewhere={(key) => setElsewhereTarget({ id: key.id })}
          onRecover={openEdit}
          onResetUsage={(apiKey, kind) =>
            setResettingTarget({ keyId: apiKey.id, kind })
          }
          selecting={selection.selecting}
          selectedIds={selection.selectedIds}
          onToggleSelect={(key) => selection.toggleId(key.id)}
        />
        {bulkFailures.length > 0 && (
          <div
            role="alert"
            data-testid="lk-key-bulk-failures"
            className="rounded-[14px] bg-[var(--lk-status-exhausted-bg)] p-3 text-[12px] text-[var(--lk-status-exhausted-fg)]"
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <p className="m-0 font-bold">
                {t("luchikey.keyTools.bulk.retryHint")}
              </p>
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={() => setBulkFailures([])}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[14px] font-semibold hover:bg-black/5 dark:hover:bg-white/10"
              >
                ×
              </button>
            </div>
            <ul className="m-0 flex list-none flex-col gap-0.5 ps-0">
              {bulkFailures.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}
        {selection.selecting && selectedKeys.length > 0 && (
          <KeyBulkBar
            count={selectedKeys.length}
            busy={bulkBusy}
            onEnable={handleBulkEnable}
            onDisable={handleBulkDisable}
            onBulkEdit={() => setBulkEditOpen(true)}
            onDelete={() => setBulkConfirm("delete")}
            onCancel={selection.exitSelectMode}
          />
        )}
      </div>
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
        role="region"
        aria-label={t("luchikey.keys.title", { defaultValue: "API Key" })}
        className="lk-page-scroll min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        {(listView.filtering || selection.selecting) && (
          <span
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="sr-only"
          >
            {selection.selecting
              ? t("luchikey.keyTools.bulk.selectedCount", {
                  count: selectedKeys.length,
                  defaultValue: `已选 ${selectedKeys.length} 张 Key`,
                })
              : t("luchikey.keys.filteredCount", {
                  shown: listView.visible.length,
                  total: keys.length,
                  defaultValue: `筛选显示 ${listView.visible.length} / ${keys.length} 张 Key`,
                })}
          </span>
        )}
        {/* 右边少留 8px：常显的滚动条槽占着（scroll-stable），看起来左右一样宽 */}
        <div
          ref={listRef}
          className="mx-auto flex w-full max-w-[1160px] flex-col pb-8 pe-[22px] ps-[30px] pt-[18px]"
        >
          {groupsProblem}
          {/* 网关那边还在 pending 的风险提醒（包括知晓过的）；没有、或网关没有这项功能时不占位置 */}
          {signedIn && (
            <KeyRiskNotices
              className="mb-3"
              compact
              keys={keys}
              togglingId={togglingId}
              onDisable={toggleStatus}
              onEdit={(key) => openEdit(key)}
            />
          )}
          {renderBody()}
        </div>
      </div>

      {signedIn && (
        <CreateKeyDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          groups={groups}
          groupsLoading={groupsQuery.isPending && !groupsQuery.data}
          groupRates={groupRates}
          initialGroupId={createInitialGroupId}
          initialAllowedModels={createInitialAllowedModels}
          onCreated={() => void refreshAll()}
          onUseElsewhere={(key) =>
            setElsewhereTarget({ id: key.id, fallback: key })
          }
        />
      )}

      <EditKeyDialog
        apiKey={editing}
        groups={groups}
        groupsLoading={groupsQuery.isPending && !groupsQuery.data}
        groupRates={groupRates}
        inUseBy={editing ? toolsUsingKey(toolKeys, editing.key) : []}
        queuePolicy={concurrencyQuery.data?.queuePolicy}
        queuePolicyLoading={concurrencyQuery.isPending}
        queuePolicyError={concurrencyQuery.isError}
        focusField={editFocus}
        onClose={() => setEditingId(null)}
        onSaved={() => void refreshAll()}
      />

      <UseElsewhereDialog
        apiKey={elsewhere}
        groups={groups}
        verifiedModels={(() => {
          if (!elsewhere) return undefined;
          const st = keyTests.stateOf(elsewhere.id);
          return st.phase === "done" ? st.result.models : undefined;
        })()}
        onClose={() => setElsewhereTarget(null)}
      />

      <KeyUsageDialog
        apiKey={usageKey}
        onClose={() => setUsageKeyId(null)}
        onViewRecords={
          onOpenUsage
            ? (key) => {
                // 用量页记着的筛选换成只看这把 Key，再过去
                focusKeyInUsage(key.id);
                setUsageKeyId(null);
                onOpenUsage();
              }
            : undefined
        }
      />

      <ConfirmDialog
        isOpen={disabling !== null}
        title={t("luchikey.keyEdit.confirmDisableTitle")}
        message={(() => {
          if (!disabling) return "";
          if (isStudioManagedKey(disabling)) {
            return t("luchikey.studio.managedDisableWarn");
          }
          const inUseApps = toolsUsingKey(toolKeys, disabling.key).map(
            (app) => APP_DISPLAY_NAME[app],
          );
          if (inUseApps.length > 0) {
            const base = t("luchikey.keyEdit.confirmDisableMessage", {
              apps: formatAppList(inUseApps, i18n.language),
            });
            return unreadyAppNames.length > 0
              ? `${base} ${t(
                  "luchikey.keyTools.bulk.disableSingleUnknownExtra",
                  {
                    apps: formatAppList(unreadyAppNames, i18n.language),
                  },
                )}`
              : base;
          }
          return t("luchikey.keyTools.bulk.disableSingleUnknown", {
            apps: formatAppList(unreadyAppNames, i18n.language),
          });
        })()}
        confirmText={t("luchikey.keyEdit.menuDisable")}
        variant="destructive"
        pending={disabling !== null && togglingId === disabling.id}
        onConfirm={async () => {
          if (!disabling || togglingId === disabling.id) return;
          const target = disabling;
          await toggle(target);
          setDisablingId(null);
        }}
        onCancel={() => {
          if (disabling !== null && togglingId === disabling.id) return;
          setDisablingId(null);
        }}
      />

      <DeleteKeyDialog
        apiKey={deleting}
        inUseBy={deleting ? toolsUsingKey(toolKeys, deleting.key) : []}
        unknownApps={unreadyApps}
        onClose={() => setDeletingId(null)}
        onDeleted={() => void refreshAll()}
      />

      <ResetKeyUsageDialog
        target={resetting}
        onClose={() => setResettingTarget(null)}
      />

      <BulkEditKeysDialog
        keys={selectedKeys}
        open={bulkEditOpen}
        groups={groups}
        groupRates={groupRates}
        toolKeys={toolKeys}
        onClose={() => setBulkEditOpen(false)}
        onSuccess={() => {
          setBulkEditOpen(false);
          selection.exitSelectMode();
        }}
        onPartialFailure={selection.retainOnly}
      />

      <ConfirmDialog
        isOpen={bulkConfirm === "disable"}
        title={t("luchikey.keyTools.bulk.disableTitle", {
          count: selectedKeys.length,
        })}
        message={
          selectedInUseApps.length > 0
            ? unreadyAppNames.length > 0
              ? `${t("luchikey.keyTools.bulk.disableMessage", {
                  apps: formatAppList(selectedInUseApps, i18n.language),
                })} ${t("luchikey.keyTools.bulk.disableSingleUnknownExtra", {
                  apps: formatAppList(unreadyAppNames, i18n.language),
                })}`
              : t("luchikey.keyTools.bulk.disableMessage", {
                  apps: formatAppList(selectedInUseApps, i18n.language),
                })
            : t("luchikey.keyTools.bulk.disableUnknownMessage", {
                apps: formatAppList(unreadyAppNames, i18n.language),
              })
        }
        confirmText={t("luchikey.keyTools.bulk.disable")}
        variant="destructive"
        pending={bulkBusy}
        onConfirm={async () => {
          await runBulkStatus(selectedKeys, "inactive", true);
        }}
        onCancel={() => {
          if (!bulkBusy) setBulkConfirm(null);
        }}
      />

      <ConfirmDialog
        isOpen={bulkConfirm === "delete"}
        title={t("luchikey.keyTools.bulk.deleteTitle", {
          count: selectedKeys.length,
        })}
        message={[
          t("luchikey.keyTools.bulk.deleteMessage"),
          ...(selectedInUseApps.length > 0
            ? [
                t("luchikey.keyTools.bulk.deleteInUse", {
                  apps: formatAppList(selectedInUseApps, i18n.language),
                }),
              ]
            : []),
          ...(unreadyAppNames.length > 0
            ? [
                t("luchikey.keyTools.bulk.deleteUnknown", {
                  apps: formatAppList(unreadyAppNames, i18n.language),
                }),
              ]
            : []),
        ].join(" ")}
        confirmText={t("luchikey.keyTools.bulk.deleteConfirm", {
          count: selectedKeys.length,
        })}
        variant="destructive"
        pending={bulkBusy}
        onConfirm={async () => {
          await runBulkDelete();
        }}
        onCancel={() => {
          if (!bulkBusy) setBulkConfirm(null);
        }}
      />
    </>
  );
}
