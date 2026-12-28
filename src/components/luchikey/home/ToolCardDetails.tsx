import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Activity, Check, ChevronDown, Sparkles } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  PillButton,
  StatusPill,
  type StatusTone,
} from "@/components/luchikey/kit";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import type { RelayAppId } from "@/config/edition";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import type { CodexImageGroupSelection } from "@/lib/luchikey/keyTools";
import type { UnifiedChannelHealth } from "@/lib/api/relayStatus";
import {
  checkRelayKey,
  formatRelayKeyCheckError,
  type RelayMode,
} from "@/lib/luchikey/relay";
import {
  isKeyExpiredByTime,
  isKnownKeyStatus,
  keyStatusTone,
  normalizeKeyStatus,
} from "@/lib/luchikey/keyTools";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { AppMode, CodexWebSocketState } from "@/types/proxy";
import { useOptionalRelayAccount } from "../account/RelayAccountProvider";

const LINE_CLASS = "m-0 truncate text-[12.5px] leading-[18px]";

interface ModeStatus {
  tone: StatusTone;
  labelKey: string;
}

/** 状态行：现在用的是哪一边。颜色只是辅助，文字总在 */
const MODE_STATUS: Record<RelayMode, ModeStatus> = {
  relay: { tone: "ok", labelKey: "luchikey.tools.relayConfigured" },
  official: { tone: "info", labelKey: "luchikey.tools.official" },
  other: { tone: "off", labelKey: "luchikey.tools.other" },
  none: { tone: "off", labelKey: "luchikey.tools.none" },
};

interface ToolStatusLineProps {
  mode: RelayMode;
  /** 还在读这个工具的配置 */
  loading: boolean;
}

/** 名字下面的状态行；还在读配置时是一条灰色占位（减少动态效果时不闪） */
export function ToolStatusLine({ mode, loading }: ToolStatusLineProps) {
  const { t } = useTranslation();
  const status = MODE_STATUS[mode];
  return (
    <div className="mt-[3px] flex min-h-[18px] min-w-0">
      {loading ? (
        <span
          aria-hidden="true"
          className="h-[18px] w-24 rounded-full bg-[var(--lk-seg-track)] motion-safe:animate-pulse"
        />
      ) : (
        <StatusPill variant="text" tone={status.tone}>
          {t(status.labelKey)}
        </StatusPill>
      )}
    </div>
  );
}

interface ToolCardDetailsProps {
  appId?: RelayAppId;
  mode: RelayMode;
  /** 中转站卡片上当前配置好的完整 Key（用来测试连通性） */
  configuredKey?: string;
  /** 工具正在用的、认出来是账号里的哪把 Key（没登录或认不出时为空） */
  accountKey: RelayApiKey | undefined;
  /** 工具里配的 Key 不是当前账号的 */
  keyNotYours: boolean;
  /** 中转站卡片上的模型（Claude Code 自己挑模型，没有） */
  model: string | undefined;
  /** 可快切的候选模型列表 */
  modelOptions?: readonly string[];
  /** 正在向中转站要这把 Key 的模型列表 */
  loadingModels?: boolean;
  onModelMenuOpenChange?: (open: boolean) => void;
  changingModel?: boolean;
  onChangeModel?: (model: string) => void;
  /** 该工具当前的路由模式（直连 / 本地路由 / 聚合） */
  appMode?: AppMode;
  /** 本地代理是否存活 */
  proxyRunning?: boolean;
  /** Codex 走不走 WebSocket、能不能升级 */
  codexWebSocket?: CodexWebSocketState;
  upgradingCodexWebSocket?: boolean;
  onUpgradeCodexWebSocket?: () => void;
  /** Codex 中转站卡片是否开启了原生生图 */
  codexImageEnabled?: boolean;
  /** 账号下该 Key 绑定分组的生图权限：undefined 表示未知 */
  codexGroupImageSupport?: boolean;
  /** 跨分组生图回退目标分组名与单价 */
  codexImageFallbackGroupName?: string;
  codexImageFallbackPrice?: number | null;
  /** 可选生图分组切换器 */
  codexImageSelection?: CodexImageGroupSelection;
  switchingCodexImageGroup?: boolean;
  onSelectCodexImageGroup?: (target: "default" | number) => void;
  /** 账号里是否有支持生图的替代 Key 或分组 */
  hasImageAlternative?: boolean;
  togglingCodexImage?: boolean;
  onToggleCodexImage?: (enabled: boolean) => void;
  onSwitchToImageKey?: () => void;
  /** 当前 Key 主分组在监控里的健康状态（仅异常 / 波动时提示） */
  groupHealth?: UnifiedChannelHealth;
  /** 本机是否检测到该 CLI 工具（未查出时 undefined，明确未装才 false） */
  cliInstalled?: boolean;
  onInstallCli?: () => void;
  onOpenStatus?: () => void;
  /** 正在用的 Key 不属于当前账号时的「换成我的 Key」（直接打开快捷换 Key 弹窗） */
  onUseMine?: () => void;
  /** 正在用的 Key 处于停用态时的一键重新启用 */
  onReenableKey?: (key: RelayApiKey) => void;
  reenablingKey?: boolean;
  /** 当前账号可用余额（用于避免 `$0` 余额时 `/v1/models` 误报绿灯） */
  accountBalance?: number;
  /** 当前账号是否有生效订阅（有订阅时 `$0` 余额仍可正常使用） */
  hasActiveSubscription?: boolean;
  /** 余额不足时的快捷充值回调 */
  onTopUp?: () => void;
  /** 正在用的 Key 有问题时的「去处理」 */
  onFixKey: () => void;
}

type TestResultState =
  | { kind: "ok"; models: number; ms: number }
  | { kind: "okZeroBalance"; models: number; ms: number }
  | { kind: "invalid" }
  | {
      kind: "rejected";
      httpStatus?: 402 | 403 | 429;
      message: string;
      rawMessage?: string;
    }
  | { kind: "error"; message: string; rawMessage?: string };

/** 额度用完用橙色（和 Key 页一致），其余状态沿用 Key 页的语气 */
function problemTone(status: string): StatusTone {
  return status === "quota_exhausted" ? "exhausted" : keyStatusTone(status);
}

/** 工具色块里状态行下面的几行小字：用的哪把 Key、模型、Key 有问题时的提示、连通性测试与 CLI 安装状态。 */
export function ToolCardDetails({
  appId,
  mode,
  configuredKey,
  accountKey,
  keyNotYours,
  model,
  modelOptions,
  loadingModels,
  onModelMenuOpenChange,
  changingModel = false,
  onChangeModel,
  appMode,
  proxyRunning,
  codexWebSocket,
  upgradingCodexWebSocket = false,
  onUpgradeCodexWebSocket,
  codexImageEnabled = false,
  codexGroupImageSupport,
  codexImageFallbackGroupName,
  codexImageFallbackPrice,
  codexImageSelection,
  switchingCodexImageGroup = false,
  onSelectCodexImageGroup,
  hasImageAlternative = false,
  togglingCodexImage = false,
  onToggleCodexImage,
  onSwitchToImageKey,
  groupHealth,
  cliInstalled,
  onInstallCli,
  onOpenStatus,
  onUseMine,
  onReenableKey,
  reenablingKey = false,
  accountBalance,
  hasActiveSubscription = false,
  onTopUp,
  onFixKey,
}: ToolCardDetailsProps) {
  const { t } = useTranslation();
  const effectiveOrigin =
    useOptionalRelayAccount()?.status?.effectiveOrigin ?? undefined;
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResultState | null>(null);
  const mountedRef = useRef(true);
  const testingRef = useRef(false);
  const latestKeyRef = useRef<string | undefined>(configuredKey);
  latestKeyRef.current = mode === "relay" ? configuredKey : undefined;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setTestResult(null);
  }, [mode, configuredKey]);

  const canTestConnection = mode === "relay" && Boolean(configuredKey);

  const handleTestConnection = async () => {
    if (!configuredKey || testingRef.current || testing) return;
    const targetKey = configuredKey;
    testingRef.current = true;
    setTesting(true);
    setTestResult(null);
    const startedAt = Date.now();
    try {
      const res = effectiveOrigin
        ? await checkRelayKey(targetKey, effectiveOrigin)
        : await checkRelayKey(targetKey);
      if (!mountedRef.current || latestKeyRef.current !== targetKey) return;
      const ms = Math.max(1, Date.now() - startedAt);
      if (res.status === "ok") {
        const models = res.chatModelCount || res.apps.length;
        const zeroBalanceNoSub =
          typeof accountBalance === "number" &&
          accountBalance <= 0 &&
          !hasActiveSubscription;
        if (zeroBalanceNoSub) {
          setTestResult({ kind: "okZeroBalance", models, ms });
          toast.warning(
            t("luchikey.tools.connectionOkZeroBalance", { models, ms }),
          );
        } else {
          setTestResult({ kind: "ok", models, ms });
          toast.success(t("luchikey.tools.connectionOk", { models, ms }));
        }
      } else if (res.status === "invalid") {
        setTestResult({ kind: "invalid" });
        toast.error(t("luchikey.tools.connectionInvalid"));
      } else if (res.status === "rejected") {
        const friendly = formatRelayKeyCheckError(t, res);
        setTestResult({
          kind: "rejected",
          httpStatus: res.httpStatus,
          message: friendly,
          rawMessage: res.message,
        });
        toast.error(friendly);
      } else {
        const friendly = formatRelayKeyCheckError(t, res);
        setTestResult({
          kind: "error",
          message: friendly,
          rawMessage: res.message,
        });
        toast.error(t("luchikey.tools.connectionFailed", { error: friendly }));
      }
    } finally {
      testingRef.current = false;
      if (mountedRef.current) setTesting(false);
    }
  };

  // Key 和模型只在正在用中转站时显示：切在官方账号时写着中转站的模型，会被当成官方在用的模型
  const keyInUse = mode === "relay" ? accountKey : undefined;
  const modelInUse = mode === "relay" ? model : undefined;
  // 按时间兜底检测已过期 Key（后端状态字段未及时回写时仍为 "active"），并归一化 "disabled" 为 "inactive"
  const rawEffectiveKeyStatus = keyInUse
    ? keyInUse.status === "active" && isKeyExpiredByTime(keyInUse)
      ? "expired"
      : keyInUse.status
    : null;
  const effectiveKeyStatus = rawEffectiveKeyStatus
    ? normalizeKeyStatus(rawEffectiveKeyStatus)
    : null;
  const problem =
    effectiveKeyStatus && effectiveKeyStatus !== "active"
      ? isKnownKeyStatus(effectiveKeyStatus)
        ? t(`luchikey.keys.status.${effectiveKeyStatus}`)
        : t("luchikey.keys.status.unknown", { status: effectiveKeyStatus })
      : null;
  const groupIssue =
    mode === "relay" && (groupHealth === "down" || groupHealth === "degraded")
      ? groupHealth
      : null;
  const missingCli = cliInstalled === false;
  const showCodexImageRow =
    appId === "codex" && mode === "relay" && Boolean(onToggleCodexImage);
  const showProxyBadge =
    mode === "relay" && (appMode === "route" || appMode === "stack");
  const showCodexWsBadge =
    appId === "codex" && mode === "relay" && codexWebSocket === "on";
  const showCodexWsUpgrade =
    appId === "codex" &&
    mode === "relay" &&
    (codexWebSocket === "upgradable" || codexWebSocket === "blocked") &&
    Boolean(onUpgradeCodexWebSocket);
  const modeStatusHint =
    !missingCli && mode !== "relay"
      ? t(
          mode === "official"
            ? "luchikey.tools.modeHintOfficial"
            : mode === "other"
              ? "luchikey.tools.modeHintOther"
              : "luchikey.tools.modeHintNone",
        )
      : null;

  if (
    !keyInUse &&
    !keyNotYours &&
    !modelInUse &&
    !groupIssue &&
    !canTestConnection &&
    !missingCli &&
    !showCodexImageRow &&
    !showProxyBadge &&
    !showCodexWsBadge &&
    !showCodexWsUpgrade &&
    !modeStatusHint
  ) {
    return null;
  }
  return (
    <div className="mt-2 flex min-w-0 flex-col gap-0.5">
      {(showProxyBadge || showCodexWsBadge || showCodexWsUpgrade) && (
        <div className="mb-1 flex min-w-0 flex-wrap items-center gap-1">
          {showProxyBadge && (
            <StatusPill
              data-testid="lk-tool-proxy-badge"
              tone={proxyRunning === false ? "warn" : "ok"}
              size="sm"
            >
              {proxyRunning === false
                ? t("luchikey.dashboard.proxyStopped")
                : t("luchikey.dashboard.proxyRunning")}
            </StatusPill>
          )}
          {showCodexWsBadge && (
            <StatusPill
              data-testid="lk-codex-ws-badge"
              tone="info"
              size="sm"
              title={t("luchikey.dashboard.codexWsTip")}
            >
              {t("luchikey.dashboard.codexWsBadge")}
            </StatusPill>
          )}
          {showCodexWsUpgrade && (
            <PillButton
              variant="link"
              data-testid="lk-codex-ws-upgrade"
              title={t("luchikey.tools.codexWsUpgradeTip")}
              disabled={upgradingCodexWebSocket}
              className="-mx-2 -my-1.5 px-2 text-[12.5px] leading-none"
              onClick={onUpgradeCodexWebSocket}
            >
              {upgradingCodexWebSocket
                ? t("luchikey.tools.codexWsUpgrading")
                : t("luchikey.tools.codexWsUpgrade")}
            </PillButton>
          )}
        </div>
      )}
      {groupIssue && (
        <div className="mb-0.5 flex min-w-0 flex-wrap items-center gap-x-1">
          <StatusPill
            tone={groupIssue === "down" ? "exhausted" : "warn"}
            size="sm"
            title={
              groupIssue === "down"
                ? t("luchikey.status.toolGroupDown")
                : t("luchikey.status.toolGroupDegraded")
            }
            className="max-w-full"
          >
            {groupIssue === "down"
              ? t("luchikey.status.toolGroupDown")
              : t("luchikey.status.toolGroupDegraded")}
          </StatusPill>
          {onOpenStatus && (
            <PillButton
              variant="link"
              className="-my-1.5 px-2 text-[12px] leading-none"
              onClick={onOpenStatus}
            >
              {t("luchikey.status.viewDetails")}
            </PillButton>
          )}
        </div>
      )}
      {keyInUse && (
        <p
          className={cn(LINE_CLASS, "text-[var(--lk-ink-3)]")}
          // 工具块窄，长名字会被截断：悬停看全名
          title={t("luchikey.tools.keyName", { name: keyInUse.name })}
        >
          {t("luchikey.tools.keyName", { name: keyInUse.name })}
        </p>
      )}
      {modeStatusHint && (
        <p
          data-testid="lk-tool-mode-hint"
          title={modeStatusHint}
          className={cn(LINE_CLASS, "text-[var(--lk-ink-3)]")}
        >
          {modeStatusHint}
        </p>
      )}
      {keyNotYours && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
          <p
            title={t("luchikey.tools.keyNotYours")}
            className={cn(
              LINE_CLASS,
              "min-w-0 font-semibold text-[var(--lk-status-warn-fg)]",
            )}
          >
            {t("luchikey.tools.keyNotYours")}
          </p>
          <PillButton
            variant="link"
            className="-my-1.5 px-2.5 text-[12.5px] leading-none"
            onClick={onUseMine ?? onFixKey}
          >
            {t("luchikey.tools.useMine")}
          </PillButton>
        </div>
      )}
      {modelInUse &&
        (onChangeModel && modelOptions && modelOptions.length > 0 ? (
          <DropdownMenu onOpenChange={onModelMenuOpenChange}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="lk-tool-model-trigger"
                disabled={changingModel}
                aria-label={t("luchikey.dashboard.switchModelAria", {
                  app: appId ? APP_DISPLAY_NAME[appId] : "",
                  model: modelInUse,
                })}
                title={t("luchikey.tools.model", { model: modelInUse })}
                className="group -mx-1.5 inline-flex max-w-full items-center gap-1 self-start rounded-md px-1.5 py-0.5 text-start text-[12.5px] leading-[18px] text-[var(--lk-ink-3)] motion-safe:transition-colors hover:bg-[var(--lk-fill)] hover:text-[var(--lk-ink-1)] disabled:opacity-50"
              >
                <span className="min-w-0 truncate">
                  {t("luchikey.tools.model", { model: modelInUse })}
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className="h-3 w-3 shrink-0 opacity-70 group-hover:opacity-100"
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="max-h-[min(320px,var(--radix-dropdown-menu-content-available-height))] min-w-[180px] overflow-y-auto"
            >
              {loadingModels && (
                <DropdownMenuItem
                  disabled
                  data-testid="lk-tool-model-loading"
                  className="text-[12px]"
                >
                  {t("luchikey.dashboard.loadingModels")}
                </DropdownMenuItem>
              )}
              {(loadingModels ? [modelInUse] : modelOptions).map((option) => (
                <DropdownMenuItem
                  key={option}
                  onSelect={() => onChangeModel(option)}
                  className="justify-between gap-2 font-mono text-[12px]"
                >
                  <span className="truncate">{option}</span>
                  {option === modelInUse && (
                    <Check
                      className="h-3.5 w-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <p
            className={cn(LINE_CLASS, "text-[var(--lk-ink-3)]")}
            title={t("luchikey.tools.model", { model: modelInUse })}
          >
            {t("luchikey.tools.model", { model: modelInUse })}
          </p>
        ))}
      {keyInUse && effectiveKeyStatus && problem && (
        <div
          data-testid="lk-tool-key-problem"
          className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5"
        >
          <StatusPill
            tone={problemTone(effectiveKeyStatus)}
            size="sm"
            title={t("luchikey.tools.keyProblem", { status: problem })}
            className="max-w-full"
          >
            {t("luchikey.tools.keyProblem", { status: problem })}
          </StatusPill>
          {effectiveKeyStatus === "inactive" && onReenableKey && (
            <PillButton
              variant="link"
              data-testid="lk-tool-reenable-key"
              disabled={reenablingKey}
              className="-my-1.5 px-2 text-[12.5px] leading-none"
              onClick={() => onReenableKey(keyInUse)}
            >
              {reenablingKey
                ? t("luchikey.tools.reenablingKey")
                : t("luchikey.tools.reenableKey")}
            </PillButton>
          )}
          {onUseMine && (
            <PillButton
              variant="link"
              data-testid="lk-tool-swap-key"
              className="-my-1.5 px-2 text-[12.5px] leading-none"
              onClick={onUseMine}
            >
              {t("luchikey.tools.swapKey")}
            </PillButton>
          )}
          <PillButton
            variant="link"
            className="-my-1.5 px-2 text-[12.5px] leading-none"
            onClick={onFixKey}
          >
            {t("luchikey.tools.fixKey")}
          </PillButton>
        </div>
      )}
      {missingCli && (
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
          <StatusPill tone="off" size="sm">
            {appId === "claude-desktop"
              ? t("luchikey.tools.desktopNotInstalled")
              : t("luchikey.tools.cliNotInstalled")}
          </StatusPill>
          {onInstallCli && (
            <PillButton
              variant="link"
              className="-my-1.5 px-2 text-[12px] leading-none"
              onClick={onInstallCli}
            >
              {t("luchikey.tools.installCli")}
            </PillButton>
          )}
        </div>
      )}
      {showCodexImageRow && (
        <div className="mt-1.5 flex min-h-[28px] min-w-0 items-center justify-between gap-2">
          {codexGroupImageSupport === false ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
              <StatusPill
                tone={codexImageEnabled ? "warn" : "off"}
                size="sm"
                className="max-w-full"
              >
                {t("luchikey.tools.codexImageTextOnlyGroup")}
              </StatusPill>
              {codexImageEnabled && (
                <PillButton
                  variant="link"
                  disabled={togglingCodexImage}
                  className="-my-1.5 px-2 text-[12px] leading-none"
                  onClick={() => onToggleCodexImage?.(false)}
                >
                  {t("luchikey.tools.codexImageDisableAction")}
                </PillButton>
              )}
              {hasImageAlternative && onSwitchToImageKey && (
                <PillButton
                  variant="link"
                  className="-my-1.5 px-2 text-[12px] leading-none"
                  onClick={onSwitchToImageKey}
                >
                  {t("luchikey.tools.codexImageSwitchKeyAction")}
                </PillButton>
              )}
            </div>
          ) : (
            <>
              <span className="flex min-w-0 items-center gap-1 text-[12.5px] font-medium leading-[18px] text-[var(--lk-ink-2)]">
                <Sparkles
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 text-[var(--lk-ink-3)]"
                />
                <span className="truncate">
                  {t("luchikey.tools.codexImageLabel")}
                </span>
              </span>
              <Switch
                data-testid="lk-codex-image-switch"
                checked={codexImageEnabled}
                disabled={togglingCodexImage}
                aria-label={t("luchikey.tools.codexImageSwitchAria", {
                  state: codexImageEnabled
                    ? t("luchikey.tools.codexImageStateOn")
                    : t("luchikey.tools.codexImageStateOff"),
                })}
                onCheckedChange={(checked) => onToggleCodexImage?.(checked)}
              />
            </>
          )}
        </div>
      )}
      {showCodexImageRow &&
        codexGroupImageSupport === true &&
        codexImageEnabled &&
        (codexImageSelection?.canSwitch && onSelectCodexImageGroup
          ? (() => {
              const siteDefaultLabel = t(
                "luchikey.tools.codexImageSiteDefault",
                { defaultValue: "站点默认" },
              );
              const currentGroupName =
                codexImageSelection.currentName.trim() || siteDefaultLabel;
              return (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      data-testid="lk-codex-image-group-trigger"
                      disabled={switchingCodexImageGroup}
                      aria-label={t("luchikey.tools.codexImageGroupAria", {
                        group: currentGroupName,
                        defaultValue: `切换 Codex 生图分组，当前 ${currentGroupName}`,
                      })}
                      title={
                        codexImageSelection.currentPrice &&
                        codexImageSelection.currentPrice > 0
                          ? t("luchikey.tools.codexImageGroupLabelWithPrice", {
                              group: currentGroupName,
                              price: codexImageSelection.currentPrice,
                              defaultValue: `生图分组：${currentGroupName}（$${codexImageSelection.currentPrice}/次）`,
                            })
                          : t("luchikey.tools.codexImageGroupLabel", {
                              group: currentGroupName,
                              defaultValue: `生图分组：${currentGroupName}`,
                            })
                      }
                      className="group -mx-1.5 inline-flex max-w-full items-center gap-1 self-start rounded-md px-1.5 py-0.5 text-start text-[11.5px] leading-[16px] text-[var(--lk-ink-3)] motion-safe:transition-colors hover:bg-[var(--lk-fill)] hover:text-[var(--lk-ink-1)] disabled:opacity-50"
                    >
                      <span className="min-w-0 truncate">
                        {codexImageSelection.currentPrice &&
                        codexImageSelection.currentPrice > 0
                          ? t("luchikey.tools.codexImageGroupLabelWithPrice", {
                              group: currentGroupName,
                              price: codexImageSelection.currentPrice,
                              defaultValue: `生图分组：${currentGroupName}（$${codexImageSelection.currentPrice}/次）`,
                            })
                          : t("luchikey.tools.codexImageGroupLabel", {
                              group: currentGroupName,
                              defaultValue: `生图分组：${currentGroupName}`,
                            })}
                      </span>
                      <ChevronDown
                        aria-hidden="true"
                        className="h-3 w-3 shrink-0 opacity-70 group-hover:opacity-100"
                      />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="min-w-[210px]">
                    {codexImageSelection.options.map((option) => {
                      const optionLabel =
                        option.name.trim() || siteDefaultLabel;
                      return (
                        <DropdownMenuItem
                          key={String(option.id)}
                          onSelect={() => onSelectCodexImageGroup(option.id)}
                          className="justify-between gap-2 text-[12px]"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate">{optionLabel}</span>
                            {option.isDefault && (
                              <span className="shrink-0 rounded bg-[var(--lk-fill)] px-1 py-0.5 text-badge leading-none text-[var(--lk-ink-3)]">
                                {t(
                                  "luchikey.tools.codexImageGroupDefaultBadge",
                                  {
                                    defaultValue: "默认",
                                  },
                                )}
                              </span>
                            )}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-[var(--lk-ink-3)]">
                            {option.price && option.price > 0
                              ? t("luchikey.tools.codexImagePerCallPrice", {
                                  price: option.price,
                                })
                              : ""}
                            {option.id === codexImageSelection.currentId && (
                              <Check
                                className="h-3.5 w-3.5 shrink-0 text-[var(--lk-ink-1)]"
                                aria-hidden="true"
                              />
                            )}
                          </span>
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
              );
            })()
          : codexImageFallbackGroupName &&
            (() => {
              const fallbackHint =
                codexImageFallbackPrice && codexImageFallbackPrice > 0
                  ? t("luchikey.tools.codexImageFallbackHintWithPrice", {
                      group: codexImageFallbackGroupName,
                      price: codexImageFallbackPrice,
                      defaultValue: `跨分组生图：${codexImageFallbackGroupName}（$${codexImageFallbackPrice}/次）`,
                    })
                  : t("luchikey.tools.codexImageFallbackHint", {
                      group: codexImageFallbackGroupName,
                      defaultValue: `跨分组生图：${codexImageFallbackGroupName}`,
                    });
              return (
                <p
                  title={fallbackHint}
                  className="m-0 line-clamp-2 break-words text-[11.5px] leading-[16px] text-[var(--lk-ink-3)]"
                >
                  {fallbackHint}
                </p>
              );
            })())}
      {canTestConnection && (
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          <PillButton
            variant="link"
            icon={Activity}
            loading={testing}
            disabled={testing}
            className="-ms-1 -my-1 px-1.5 text-[12px] leading-none"
            onClick={() => void handleTestConnection()}
          >
            {testing
              ? t("luchikey.tools.testingConnection")
              : t("luchikey.tools.testConnection")}
          </PillButton>
          {testResult && (
            <>
              <StatusPill
                data-testid="lk-tool-connection-result"
                tone={testResult.kind === "ok" ? "ok" : "warn"}
                size="sm"
                title={
                  testResult.kind === "ok"
                    ? t("luchikey.tools.connectionOk", {
                        models: testResult.models,
                        ms: testResult.ms,
                      })
                    : testResult.kind === "okZeroBalance"
                      ? t("luchikey.tools.connectionOkZeroBalance", {
                          models: testResult.models,
                          ms: testResult.ms,
                        })
                      : testResult.kind === "invalid"
                        ? t("luchikey.tools.connectionInvalid")
                        : testResult.kind === "rejected"
                          ? testResult.rawMessage || testResult.message
                          : testResult.rawMessage ||
                            t("luchikey.tools.connectionFailed", {
                              error: testResult.message,
                            })
                }
                className="max-w-full"
              >
                {testResult.kind === "ok"
                  ? t("luchikey.tools.connectionOk", {
                      models: testResult.models,
                      ms: testResult.ms,
                    })
                  : testResult.kind === "okZeroBalance"
                    ? t("luchikey.tools.connectionOkZeroBalance", {
                        models: testResult.models,
                        ms: testResult.ms,
                      })
                    : testResult.kind === "invalid"
                      ? t("luchikey.tools.connectionInvalid")
                      : testResult.kind === "rejected"
                        ? testResult.message
                        : t("luchikey.tools.connectionFailed", {
                            error: testResult.message,
                          })}
              </StatusPill>
              {(testResult.kind === "okZeroBalance" ||
                (testResult.kind === "rejected" &&
                  testResult.httpStatus === 402)) &&
                onTopUp && (
                  <PillButton
                    variant="link"
                    data-testid="lk-tool-connection-topup"
                    className="-my-1 px-1.5 text-[12px] leading-none"
                    onClick={onTopUp}
                  >
                    {t("luchikey.tools.connectionTopUp")}
                  </PillButton>
                )}
              {(testResult.kind === "invalid" ||
                (testResult.kind === "rejected" &&
                  testResult.httpStatus === 403)) &&
                onUseMine && (
                  <PillButton
                    variant="link"
                    data-testid="lk-tool-connection-swap-key"
                    className="-my-1 px-1.5 text-[12px] leading-none"
                    onClick={onUseMine}
                  >
                    {t("luchikey.tools.swapKey")}
                  </PillButton>
                )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
