import { memo, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Settings, SlidersHorizontal } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  IconCircleButton,
  PillButton,
  SegmentedSwitch,
  ToolMark,
  type SegmentedOption,
} from "@/components/luchikey/kit";
import { useMountedRef } from "@/hooks/useMountedRef";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import {
  codexAllowsImageGeneration,
  codexImageGenerationInfo,
  codexImageGroupSelection,
  computeNextCodexImageGroupIds,
  groupTools,
  isKeyExpiredByTime,
} from "@/lib/luchikey/keyTools";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { isStudioManagedKey } from "@/lib/luchikey/studioKeys";
import type { UnifiedChannelHealth } from "@/lib/api/relayStatus";
import { useOptionalRelayAccountActions } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys, usePublicSettings } from "../account/queries";
import type { ChannelStatusOverview } from "../account/statusQueries";
import type { RelayAppId } from "@/config/edition";
import {
  useToggleCodexImageGeneration,
  useUpgradeCodexWebSocket,
} from "../useRelayActions";
import { useQuickModelOptions, useQuickModelSwitch } from "./toolQuickActions";
import { ToolCardDetails, ToolStatusLine } from "./ToolCardDetails";
import {
  useToolRelayState,
  useToolSwitch,
  type SwitchTarget,
} from "./useToolTile";

const loadKeyEditApi = () => import("@/lib/api/relayKeyEdit");

/** 44px 白圆里工具图形的边长（照效果图） */
const MARK_GLYPH_SIZE = 24;

interface ToolCardProps {
  appId: RelayAppId;
  /** 登录了才有：用来认出工具正在用的是账号里的哪把 Key */
  accountKeys: RelayApiKey[] | undefined;
  /** 登录了才有：用来判断 Codex 所用分组是否支持生图 */
  accountGroups?: readonly RelayGroup[];
  /** 当前服务状态总览（用于识别此工具所用分组是否波动或异常） */
  statusOverview?: ChannelStatusOverview;
  /** 当前账号可用余额（传递给测试连接，避免 `$0` 余额误报绿灯） */
  accountBalance?: number;
  /** 当前账号是否有生效订阅 */
  hasActiveSubscription?: boolean;
  /** 余额不足时的快捷充值入口 */
  onTopUp?: () => void;
  /** 本机是否检测到该 CLI 工具（undefined 表示未知/加载中） */
  cliInstalled?: boolean;
  /** 首页共享的本地代理运行态（传入时复用单份 2s 轮询，传 null 表示尚未知但由父级管理） */
  proxyRunning?: boolean | null;
  onInstallCli?: () => void;
  onOpenStatus?: () => void;
  /** 不给时不显示「高级设置」 */
  onOpenToolPage?: (appId: RelayAppId) => void;
  /** 「配置中转站」：还没配置时是藏青主按钮，配置过了是换 Key 的次按钮 */
  onSetUp: (
    appId: RelayAppId,
    currentKey?: string,
    options?: { preferImageKey?: boolean },
  ) => void;
  /** 正在用的 Key 有问题时的「去处理」 */
  onFixKey: () => void;
}

/**
 * 首页「我的工具」的一块工具色块（风格 D）：白圆标志 +「配置中转站」、名字 +「高级设置」、
 * 状态行、用的哪把 Key、底部的「中转站 | 官方」大开关。读配置、切换的逻辑在 useToolTile。
 */
export const ToolCard = memo(function ToolCard({
  appId,
  accountKeys,
  accountGroups,
  statusOverview,
  accountBalance,
  hasActiveSubscription,
  onTopUp,
  cliInstalled,
  proxyRunning,
  onInstallCli,
  onOpenStatus,
  onOpenToolPage,
  onSetUp,
  onFixKey,
}: ToolCardProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const relayAccount = useOptionalRelayAccountActions();
  const mountedRef = useMountedRef();
  const headingId = useId();
  const state = useToolRelayState(appId, accountKeys, proxyRunning);
  const handleSetUpTarget = (id: RelayAppId) =>
    onSetUp(id, state.configuredKey);
  const { busy, switchTo } = useToolSwitch(appId, state, handleSetUpTarget);
  const toggleCodexImage = useToggleCodexImageGeneration();
  const quickModelSwitch = useQuickModelSwitch();
  const { upgrading: upgradingWebSocket, upgrade: upgradeCodexWebSocket } =
    useUpgradeCodexWebSocket();
  const [togglingImage, setTogglingImage] = useState(false);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [switchingImageGroup, setSwitchingImageGroup] = useState(false);
  const [reenablingKey, setReenablingKey] = useState(false);
  const togglingImageRef = useRef(false);
  const switchingModelRef = useRef(false);
  const switchingImageGroupRef = useRef(false);
  const reenablingKeyRef = useRef(false);
  const { isLoading, mode } = state;
  const name = APP_DISPLAY_NAME[appId];
  // 读完配置才知道配没配：读的时候先画成次按钮，免得藏青色一闪而过
  const needsSetUp = !isLoading && !state.configured;
  const publicSettings = usePublicSettings(
    appId === "codex" && Boolean(accountGroups),
  ).data;
  const codexFallback = publicSettings
    ? {
        enabled: publicSettings.codexImageFallbackEnabled,
        groupName: publicSettings.codexImageFallbackGroupName,
        price: publicSettings.codexImageFallbackPrice,
      }
    : undefined;
  const codexImageInfo =
    appId === "codex" && state.accountKey && accountGroups
      ? codexImageGenerationInfo(state.accountKey, accountGroups, codexFallback)
      : undefined;
  const rawCodexImageSelection =
    appId === "codex" &&
    mode === "relay" &&
    state.accountKey &&
    accountGroups &&
    !state.keyNotYours
      ? codexImageGroupSelection(state.accountKey, accountGroups, codexFallback)
      : undefined;
  const codexImageSelection =
    rawCodexImageSelection && publicSettings?.apiKeyMultiGroupEnabled !== true
      ? { ...rawCodexImageSelection, canSwitch: false }
      : rawCodexImageSelection;
  const codexGroupImageSupport = codexImageInfo?.allowed;
  const hasImageAlternative =
    appId === "codex" &&
    accountGroups !== undefined &&
    (accountKeys?.some(
      (k) =>
        !isStudioManagedKey(k) &&
        k.status === "active" &&
        !isKeyExpiredByTime(k) &&
        codexAllowsImageGeneration(k, accountGroups, codexFallback) === true,
    ) ||
      accountGroups.some(
        (g) =>
          groupTools(g).includes("codex") &&
          (g.allowImageGeneration === true ||
            (g.platform.trim().toLowerCase() === "openai" &&
              codexFallback?.enabled === true)),
      ));
  const cardBusy =
    busy !== null ||
    togglingImage ||
    switchingModel ||
    switchingImageGroup ||
    reenablingKey;
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const { options: modelOptions, loading: loadingModels } =
    useQuickModelOptions(
      appId,
      state.model,
      state.configuredKey,
      modelMenuOpen,
    );
  const handleChangeModel =
    appId === "codex" || appId === "gemini"
      ? async (nextModel: string) => {
          if (switchingModelRef.current || switchingModel) return;
          switchingModelRef.current = true;
          setSwitchingModel(true);
          try {
            await quickModelSwitch(appId, nextModel);
          } finally {
            switchingModelRef.current = false;
            setSwitchingModel(false);
          }
        }
      : undefined;
  const handleReenableKey = async (targetKey: RelayApiKey) => {
    if (reenablingKeyRef.current || reenablingKey) return;
    reenablingKeyRef.current = true;
    setReenablingKey(true);
    const sessionTarget = captureProfileTarget(queryClient);
    try {
      const { keyEditApi } = await loadKeyEditApi();
      await keyEditApi.update(targetKey.id, { status: "active" });
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.keys });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.dashboard,
      });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.keyDetail(targetKey.id),
      });
      toast.success(
        t("luchikey.tools.reenableKeyOk", { name: targetKey.name }),
      );
    } catch (err) {
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      relayAccount?.reportError(err);
      toast.error(
        t("luchikey.tools.reenableKeyFailed", {
          error: relayErrorMessage(t, err),
        }),
      );
    } finally {
      reenablingKeyRef.current = false;
      if (mountedRef.current) setReenablingKey(false);
    }
  };

  const handleToggleCodexImage = async (enabled: boolean) => {
    if (togglingImageRef.current || togglingImage) return;
    togglingImageRef.current = true;
    setTogglingImage(true);
    try {
      await toggleCodexImage(enabled);
    } finally {
      togglingImageRef.current = false;
      setTogglingImage(false);
    }
  };
  const handleSelectCodexImageGroup = async (target: "default" | number) => {
    const accountKey = state.accountKey;
    if (
      !accountKey ||
      !accountGroups ||
      !codexImageSelection ||
      switchingImageGroupRef.current ||
      switchingImageGroup
    ) {
      return;
    }
    if (target === codexImageSelection.currentId) return;
    const next = computeNextCodexImageGroupIds(
      accountKey,
      accountGroups,
      target,
    );
    if (!next) return;
    const pickedOption = codexImageSelection.options.find(
      (opt) => opt.id === target,
    );
    const pickedName =
      pickedOption?.name?.trim() ||
      (target === "default"
        ? t("luchikey.tools.codexImageSiteDefault", {
            defaultValue: "站点默认",
          })
        : String(target));
    switchingImageGroupRef.current = true;
    setSwitchingImageGroup(true);
    const sessionTarget = captureProfileTarget(queryClient);
    try {
      const { keyEditApi } = await loadKeyEditApi();
      await keyEditApi.update(accountKey.id, {
        groupId: next.groupId,
        groupIds: next.groupIds,
      });
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      void queryClient.invalidateQueries({ queryKey: relayQueryKeys.keys });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.dashboard,
      });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.keyDetail(accountKey.id),
      });
      toast.success(
        t("luchikey.tools.codexImageGroupSwitched", {
          group: pickedName,
          defaultValue: `已将生图分组切换为 ${pickedName}`,
        }),
      );
    } catch (err) {
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      relayAccount?.reportError(err);
      toast.error(
        t("luchikey.tools.codexImageGroupSwitchFailed", {
          error: relayErrorMessage(t, err),
          defaultValue: `切换生图分组失败：${relayErrorMessage(t, err)}`,
        }),
      );
    } finally {
      switchingImageGroupRef.current = false;
      if (mountedRef.current) setSwitchingImageGroup(false);
    }
  };
  const groupHealth = (() => {
    if (mode !== "relay" || !state.accountKey || !statusOverview) {
      return undefined;
    }
    const candidates: UnifiedChannelHealth[] = [];
    const ids = new Set<number>();
    if (state.accountKey.groupId != null) ids.add(state.accountKey.groupId);
    for (const id of state.accountKey.groupIds ?? []) ids.add(id);
    if (state.accountKey.group?.id != null) ids.add(state.accountKey.group.id);
    for (const id of ids) {
      const h = statusOverview.byGroupId.get(id);
      if (h) candidates.push(h);
    }
    const primaryName = state.accountKey.group?.name?.trim().toLowerCase();
    if (primaryName) {
      const h = statusOverview.byGroupName.get(primaryName);
      if (h) candidates.push(h);
    }
    return (
      candidates.find((h) => h === "down") ??
      candidates.find((h) => h === "degraded") ??
      candidates[0]
    );
  })();

  const options: readonly SegmentedOption<SwitchTarget>[] = [
    { value: "relay", label: t("luchikey.tools.relay") },
    { value: "official", label: t("luchikey.tools.official") },
  ];

  return (
    <article
      aria-labelledby={headingId}
      aria-busy={isLoading || undefined}
      data-testid={`lk-tool-card-${appId}`}
      data-mode={mode}
      data-app={appId}
      className="lk-tool-tile flex min-w-0 flex-col p-[18px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToolMark app={appId} glyphSize={MARK_GLYPH_SIZE} />
        <PillButton
          variant={needsSetUp ? "primary" : "outline"}
          size="sm"
          icon={SlidersHorizontal}
          disabled={cardBusy}
          // sm 的字号和内边距 + 36px 的高度（点击区域不小于 36）
          className="h-9"
          onClick={() => handleSetUpTarget(appId)}
        >
          {t("luchikey.tools.setUp")}
        </PillButton>
      </div>

      <div className="mt-3.5 flex min-w-0 items-center gap-2">
        <h3
          id={headingId}
          title={name}
          className="m-0 min-w-0 flex-1 truncate text-[16px] font-extrabold leading-[22px] text-[var(--lk-ink-1)]"
        >
          {name}
        </h3>
        {onOpenToolPage && (
          <IconCircleButton
            aria-label={t("luchikey.tools.advanced")}
            icon={Settings}
            variant="ghost"
            disabled={cardBusy}
            // 36px 的按钮不撑高 22px 的标题行
            className="-my-[7px]"
            onClick={() => onOpenToolPage(appId)}
          />
        )}
      </div>

      <ToolStatusLine mode={mode} loading={isLoading} />

      <ToolCardDetails
        appId={appId}
        mode={mode}
        configuredKey={state.configuredKey}
        accountKey={state.accountKey}
        keyNotYours={state.keyNotYours}
        model={state.model}
        modelOptions={modelOptions}
        loadingModels={loadingModels}
        onModelMenuOpenChange={setModelMenuOpen}
        changingModel={cardBusy}
        onChangeModel={
          handleChangeModel
            ? (nextModel) => void handleChangeModel(nextModel)
            : undefined
        }
        appMode={state.appMode}
        proxyRunning={state.proxyRunning}
        codexWebSocket={state.codexWebSocket}
        upgradingCodexWebSocket={upgradingWebSocket}
        onUpgradeCodexWebSocket={() => void upgradeCodexWebSocket()}
        codexImageEnabled={state.codexImageEnabled}
        codexGroupImageSupport={codexGroupImageSupport}
        codexImageFallbackGroupName={
          codexImageInfo?.viaFallback
            ? codexImageInfo.fallbackGroupName
            : undefined
        }
        codexImageFallbackPrice={
          codexImageInfo?.viaFallback ? codexImageInfo.fallbackPrice : undefined
        }
        codexImageSelection={codexImageSelection}
        switchingCodexImageGroup={cardBusy}
        onSelectCodexImageGroup={(target) =>
          void handleSelectCodexImageGroup(target)
        }
        hasImageAlternative={hasImageAlternative}
        togglingCodexImage={cardBusy}
        onToggleCodexImage={(enabled) => void handleToggleCodexImage(enabled)}
        onSwitchToImageKey={() =>
          onSetUp(appId, state.configuredKey, { preferImageKey: true })
        }
        groupHealth={groupHealth}
        cliInstalled={cliInstalled}
        onInstallCli={onInstallCli}
        onOpenStatus={onOpenStatus}
        onUseMine={() => onSetUp(appId, state.configuredKey)}
        onReenableKey={(key) => void handleReenableKey(key)}
        reenablingKey={reenablingKey}
        accountBalance={accountBalance}
        hasActiveSubscription={hasActiveSubscription}
        onTopUp={onTopUp}
        onFixKey={onFixKey}
      />

      <div className="mt-auto pt-3.5">
        <SegmentedSwitch
          options={options}
          value={mode === "relay" || mode === "official" ? mode : null}
          onChange={(target) => void switchTo(target)}
          ariaLabel={name}
          size="lg"
          fullWidth
          disabled={isLoading || cardBusy}
          busyValue={busy}
          // 三块并排时一块只有 ~200px 宽：按钮左右留窄一点，「✓ 中转站」不被截断
          className="[&>button]:px-1.5"
        />
      </div>
    </article>
  );
});
