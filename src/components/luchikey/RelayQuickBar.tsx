import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  AppWindow,
  ArrowLeftRight,
  ChevronDown,
  KeyRound,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { PillButton } from "@/components/luchikey/kit";
import { providersApi } from "@/lib/api";
import { toast } from "@/lib/toast";
import { reportFrontendError } from "@/lib/frontendLogger";
import { cn } from "@/lib/utils";
import { showDesktopRestartableToast } from "@/utils/desktopRestartToast";
import {
  formatLocalSwitchError,
  translateLocalSwitchError,
} from "@/utils/errorUtils";
import type { Provider } from "@/types";
import { appHas } from "@/config/appSpecs";
import {
  LUCHIKEY_SHELL_ENABLED,
  RELAY_APPS,
  type RelayAppId,
} from "@/config/edition";
import {
  findOfficialProvider,
  findRelayProvider,
  formatAppList,
  isCodexRelayImageEnabled,
  relayModeOf,
  switchRelayMode,
  type RelayAppResult,
} from "@/lib/luchikey/relay";
import {
  codexImageGenerationInfo,
  isInactiveKeyStatus,
  isKeyExpiredByTime,
  relayProviderKey,
} from "@/lib/luchikey/keyTools";
import {
  usePublicSettings,
  useRelayGroups,
  useRelayKeys,
  useRelayStatus,
} from "./account/queries";
import { RelaySetupDialog } from "./RelaySetupDialog";
import { RelayBalanceCard, RelayModeChip } from "./RelayQuickBarParts";
import { useOpenRelayConsole } from "./useOpenRelayConsole";
import {
  notifySwitchResultExtras,
  showCodexOfficialHintOnce,
  showMultiDesktopRestartableToast,
  useRefreshTools,
  useToggleCodexImageGeneration,
} from "./useRelayActions";

interface RelayQuickBarProps {
  appId: RelayAppId;
  providers: Record<string, Provider>;
  currentProviderId: string | null | undefined;
  /** 页面自己的切换动作（带它那套提示和路由判断），切当前工具时用它 */
  onSwitch: (provider: Provider) => Promise<void> | void;
  /**
   * 左边显示余额的小会员卡（登录后才有）。默认跟着外壳走：测试环境里外壳关着，上游的整机
   * 测试就不会去查账号状态（那边没有这些接口的模拟）。
   */
  showBalance?: boolean;
}

/** 正在进行的操作：对应的按钮转圈，其余按钮先禁用 */
type BarAction = "relay" | "official" | "all" | "image";

/** 提示停留多久（毫秒） */
const ERROR_TOAST_MS = 8000;
const SUCCESS_TOAST_MS = 6000;

/** 横幅里的按钮高 40、图标和字隔 6（效果图），比套件的 lg 矮一档 */
const BAR_BUTTON = "h-10 gap-1.5";
/** 透明按钮在浅蓝横幅上的悬停底用半透明白：套件默认的浅灰在横幅上看不出来 */
const BAR_GHOST = "hover:bg-[var(--lk-window-hover)]";
/** 「更多」没有前置图标：字和箭头隔 4、右边收到 12（效果图） */
const BAR_MORE = "gap-1 pe-3 ps-3.5";

const appNames = (apps: readonly RelayAppId[], language: string | undefined) =>
  formatAppList(
    apps.map((app) => APP_DISPLAY_NAME[app]),
    language,
  );

/** 现在用的是不是这张卡；读不到按「不是」算。 */
async function isCurrentProvider(
  appId: RelayAppId,
  providerId: string,
): Promise<boolean> {
  try {
    return (await providersApi.getCurrent(appId)) === providerId;
  } catch (error) {
    reportFrontendError(
      "[luchikey] Failed to read the current provider",
      error,
    );
    return false;
  }
}

/**
 * 工具页面顶部的中转站横幅（风格 D）：标题、当前用的是哪边、一键切到另一边；还没配置中转站时
 * 主按钮是「配置中转站」。登录后左边斜放一张显示余额的小会员卡。
 */
export function RelayQuickBar({
  appId,
  providers,
  currentProviderId,
  onSwitch,
  showBalance = LUCHIKEY_SHELL_ENABLED,
}: RelayQuickBarProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [setupOpen, setSetupOpen] = useState(false);
  const [pending, setPending] = useState<BarAction | null>(null);
  const inFlightRef = useRef(false);
  const openConsole = useOpenRelayConsole();
  const refresh = useRefreshTools();
  const toggleCodexImageAction = useToggleCodexImageGeneration();
  const busy = pending !== null;

  const accountStatus = useRelayStatus(showBalance);
  const userId = accountStatus.data?.user?.id;
  const prevUserIdRef = useRef<number | undefined>(userId);
  useEffect(() => {
    if (prevUserIdRef.current !== userId) {
      prevUserIdRef.current = userId;
      setSetupOpen(false);
    }
  }, [userId]);
  const signedIn = showBalance && accountStatus.data?.signedIn === true;
  const keysQuery = useRelayKeys(signedIn);
  const groupsQuery = useRelayGroups(signedIn && appId === "codex");

  const mode = relayModeOf(appId, providers, currentProviderId);
  const relayProvider = findRelayProvider(appId, providers);
  const officialProvider = findOfficialProvider(appId, providers);
  const activeRelayProvider =
    mode === "relay" && currentProviderId
      ? providers[currentProviderId]
      : relayProvider;
  const activeRelayKeyValue = activeRelayProvider
    ? relayProviderKey(appId, activeRelayProvider.settingsConfig)
    : undefined;
  const matchedAccountKey =
    activeRelayKeyValue && keysQuery.data
      ? keysQuery.data.find((k) => k.key === activeRelayKeyValue)
      : undefined;
  const activeKeyProblem:
    | "deleted"
    | "inactive"
    | "expired"
    | "quota_exhausted"
    | null = (() => {
    if (
      !signedIn ||
      mode !== "relay" ||
      !activeRelayKeyValue ||
      !keysQuery.isSuccess ||
      !keysQuery.data
    ) {
      return null;
    }
    if (!matchedAccountKey) return "deleted";
    if (
      matchedAccountKey.status === "expired" ||
      isKeyExpiredByTime(matchedAccountKey)
    ) {
      return "expired";
    }
    if (isInactiveKeyStatus(matchedAccountKey.status)) return "inactive";
    if (matchedAccountKey.status === "quota_exhausted") {
      return "quota_exhausted";
    }
    return null;
  })();
  const codexImageEnabled =
    appId === "codex" && isCodexRelayImageEnabled(activeRelayProvider);
  const activeCodexKeyValue =
    appId === "codex" ? activeRelayKeyValue : undefined;
  const activeCodexKey =
    activeCodexKeyValue && keysQuery.data
      ? keysQuery.data.find((k) => k.key === activeCodexKeyValue)
      : undefined;
  const publicSettings = usePublicSettings(Boolean(activeCodexKey));
  const codexImageSupport =
    appId === "codex" && activeCodexKey && groupsQuery.data
      ? codexImageGenerationInfo(
          activeCodexKey,
          groupsQuery.data,
          publicSettings.data
            ? {
                enabled: publicSettings.data.codexImageFallbackEnabled,
                groupName: publicSettings.data.codexImageFallbackGroupName,
                price: publicSettings.data.codexImageFallbackPrice,
              }
            : undefined,
        )
      : undefined;
  const currentName = currentProviderId
    ? providers[currentProviderId]?.name
    : undefined;

  const statusText =
    mode === "relay"
      ? t("luchikey.bar.statusRelay")
      : mode === "official"
        ? t("luchikey.bar.statusOfficial")
        : mode === "other"
          ? t("luchikey.bar.statusOther", { name: currentName ?? "" })
          : t("luchikey.bar.statusNone");

  const run = async (action: BarAction, task: () => Promise<void>) => {
    if (inFlightRef.current || busy) return;
    inFlightRef.current = true;
    setPending(action);
    try {
      await task();
    } catch (error) {
      // 正常情况下切换结果都由 reportResults 提示；走到这里是意外，照样告诉用户哪个工具没切成
      reportFrontendError("[luchikey] Relay switch failed", error);
      toast.error(
        t("luchikey.switch.failed", {
          app:
            action === "all"
              ? appNames(RELAY_APPS, i18n.language)
              : APP_DISPLAY_NAME[appId],
          error: formatLocalSwitchError(error, t) || t("common.unknown"),
        }),
        { duration: ERROR_TOAST_MS, closeButton: true },
      );
    } finally {
      inFlightRef.current = false;
      setPending(null);
    }
  };

  const reportResults = (
    target: "relay" | "official",
    results: readonly RelayAppResult[],
  ) => {
    const notConfigured = results.filter(
      (result) => !result.ok && result.error === "relay_not_configured",
    );
    const failed = results.filter(
      (result) => !result.ok && result.error !== "relay_not_configured",
    );
    const switched = results.filter((result) => result.ok && !result.unchanged);
    const unchanged = results.filter((result) => result.ok && result.unchanged);

    for (const result of failed) {
      const localized = result.error
        ? translateLocalSwitchError(result.error, t) || result.error
        : t("common.unknown");
      toast.error(
        t("luchikey.switch.failed", {
          app: APP_DISPLAY_NAME[result.appId],
          error: localized,
        }),
        { duration: ERROR_TOAST_MS, closeButton: true },
      );
    }
    if (switched.length > 0) {
      const apps = appNames(
        switched.map((result) => result.appId),
        i18n.language,
      );
      const message =
        target === "relay"
          ? t("luchikey.switch.toRelay", { apps })
          : t("luchikey.switch.toOfficial", { apps });
      const restartableApps = switched
        .map((result) => result.appId)
        .filter((a) => appHas(a, "desktopApp"));
      if (restartableApps.length === 1) {
        showDesktopRestartableToast({
          app: restartableApps[0],
          message,
          t,
          options: {
            description: t("luchikey.switch.restartHint"),
            duration: SUCCESS_TOAST_MS,
            closeButton: true,
          },
          queryClient,
        });
      } else if (restartableApps.length > 1) {
        showMultiDesktopRestartableToast({
          apps: restartableApps,
          message,
          t,
          options: {
            description: t("luchikey.switch.restartHint"),
            duration: SUCCESS_TOAST_MS,
            closeButton: true,
          },
          queryClient,
        });
      } else {
        toast.success(message, {
          description: t("luchikey.switch.restartHint"),
          duration: SUCCESS_TOAST_MS,
          closeButton: true,
        });
      }
      notifySwitchResultExtras(switched, t);
    } else if (unchanged.length > 0 && failed.length === 0) {
      const apps = appNames(
        unchanged.map((result) => result.appId),
        i18n.language,
      );
      toast.info(
        target === "relay"
          ? t("luchikey.switch.alreadyRelay", { apps })
          : t("luchikey.switch.alreadyOfficial", { apps }),
      );
    }
    // 一个都没配置过：直接打开配置；部分没配置过：提示哪个工具已跳过
    if (
      target === "relay" &&
      notConfigured.length === results.length &&
      results.length > 0
    ) {
      toast.info(t("luchikey.switch.noRelay"));
      setSetupOpen(true);
    } else if (target === "relay" && notConfigured.length > 0) {
      const apps = appNames(
        notConfigured.map((result) => result.appId),
        i18n.language,
      );
      toast.info(t("luchikey.switch.partialNoRelay", { apps }));
    }
  };

  const switchToRelay = () =>
    run("relay", async () => {
      if (!relayProvider) {
        setSetupOpen(true);
        return;
      }
      await onSwitch(relayProvider);
    });

  const switchToOfficial = () =>
    run("official", async () => {
      let nowOfficial: boolean;
      if (officialProvider) {
        await onSwitch(officialProvider);
        // 页面的切换动作被拦下（比如路由模式下不能切官方）或失败时不抛错：照切完的实际情况判断
        nowOfficial =
          appId === "codex" &&
          (await isCurrentProvider(appId, officialProvider.id));
      } else {
        // 官方卡被删掉了：补一张再切
        const result = await switchRelayMode(appId, "official");
        await refresh([appId]);
        reportResults("official", [result]);
        nowOfficial = result.ok;
      }
      if (appId === "codex" && nowOfficial) showCodexOfficialHintOnce(t);
    });

  const switchAll = (target: "relay" | "official") =>
    run("all", async () => {
      const results: RelayAppResult[] = [];
      for (const app of RELAY_APPS) {
        results.push(await switchRelayMode(app, target));
      }
      await refresh(RELAY_APPS);
      reportResults(target, results);
      const codexSwitched = results.some(
        (result) => result.appId === "codex" && result.ok && !result.unchanged,
      );
      if (target === "official" && codexSwitched) showCodexOfficialHintOnce(t);
    });

  const toggleCodexImage = () =>
    run("image", async () => {
      const next = !codexImageEnabled;
      if (next && codexImageSupport?.allowed === false) {
        toast.info(
          t("luchikey.tools.codexImageSwitchKeyHint", {
            defaultValue: "当前 Key 所在分组不支持生图，请更换支持生图的 Key。",
          }),
        );
        setSetupOpen(true);
        return;
      }
      await toggleCodexImageAction(next, {
        inactive: mode !== "relay",
        onNotConfigured: () => setSetupOpen(true),
      });
    });

  return (
    <>
      <section
        aria-label={t("luchikey.bar.title")}
        data-testid="relay-quick-bar"
        className="lk-banner mx-6 mb-3 mt-3 flex shrink-0 flex-wrap items-center gap-[26px] px-[26px] py-6"
      >
        {/* 右上角的同心细圆纹样（装饰，线色由 lk-banner 给） */}
        <span
          aria-hidden="true"
          className="lk-guilloche pointer-events-none absolute -right-[150px] -top-[150px] h-[300px] w-[300px]"
        />
        {showBalance && <RelayBalanceCard appId={appId} />}
        <div className="relative min-w-0 flex-[1_1_360px]">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <h2 className="m-0 text-[17px] font-extrabold leading-6 text-[var(--lk-ink-1)]">
              {t("luchikey.bar.title")}
            </h2>
            <RelayModeChip mode={mode} label={statusText} />
          </div>
          <p className="m-0 mt-1.5 flex items-start gap-1.5 text-[13.5px] leading-5 text-[var(--lk-ink-2)]">
            <ShieldCheck
              aria-hidden="true"
              className="lk-icon mt-[2.5px] h-[15px] w-[15px] shrink-0 text-[var(--lk-badge-green-fg)]"
            />
            <span className="min-w-0">{t("luchikey.bar.sessionsHint")}</span>
          </p>
          {activeKeyProblem && (
            <div
              role={activeKeyProblem === "deleted" ? "status" : "alert"}
              data-testid="relay-key-health-warning"
              className={cn(
                "mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[12.5px]",
                activeKeyProblem === "deleted"
                  ? "border-[color-mix(in_srgb,var(--lk-status-warn-fg)_30%,transparent)] bg-[var(--lk-status-warn-bg)] text-[var(--lk-status-warn-fg)]"
                  : "border-[color-mix(in_srgb,var(--lk-danger-fg)_30%,transparent)] bg-[var(--lk-danger-bg,rgba(239,68,68,0.08))] text-[var(--lk-danger-fg)]",
              )}
            >
              <span className="flex min-w-0 items-center gap-1.5 font-semibold">
                <AlertTriangle
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0"
                />
                <span className="min-w-0">
                  {activeKeyProblem === "deleted"
                    ? t("luchikey.relayFlows.keyNotInAccountWarning", {
                        defaultValue:
                          "当前激活的 Key 不属于当前账号或已删除，若无法调用请更换。",
                      })
                    : activeKeyProblem === "expired"
                      ? t("luchikey.relayFlows.keyExpiredWarning", {
                          defaultValue:
                            "当前激活的中转站 Key 已过期，请更换可用 Key。",
                        })
                      : activeKeyProblem === "inactive"
                        ? t("luchikey.relayFlows.keyInactiveWarning", {
                            defaultValue:
                              "当前激活的中转站 Key 已停用，请更换可用 Key。",
                          })
                        : t("luchikey.relayFlows.keyQuotaExhaustedWarning", {
                            defaultValue:
                              "当前激活的中转站 Key 额度已用完，请更换或调整额度。",
                          })}
                </span>
              </span>
              <PillButton
                type="button"
                variant="primary"
                size="sm"
                icon={KeyRound}
                disabled={busy}
                onClick={() => setSetupOpen(true)}
              >
                {t("luchikey.relayFlows.replaceKeyNow", {
                  defaultValue: "一键更换 Key",
                })}
              </PillButton>
            </div>
          )}
          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            {mode !== "relay" && (
              <PillButton
                variant="primary"
                size="lg"
                className={BAR_BUTTON}
                icon={relayProvider ? ArrowLeftRight : SlidersHorizontal}
                loading={pending === "relay"}
                disabled={busy}
                onClick={() => void switchToRelay()}
              >
                {relayProvider
                  ? t("luchikey.bar.switchToRelay")
                  : t("luchikey.bar.setup")}
              </PillButton>
            )}
            {mode !== "official" && (
              <PillButton
                variant="outline"
                size="lg"
                className={BAR_BUTTON}
                icon={ArrowLeftRight}
                loading={pending === "official"}
                disabled={busy}
                onClick={() => void switchToOfficial()}
              >
                {t("luchikey.bar.switchToOfficial")}
              </PillButton>
            )}
            {relayProvider && (
              <PillButton
                variant="ghost"
                size="lg"
                className={cn(BAR_BUTTON, BAR_GHOST)}
                icon={KeyRound}
                disabled={busy}
                onClick={() => setSetupOpen(true)}
              >
                {t("luchikey.bar.changeKey")}
              </PillButton>
            )}
            {appId === "codex" && relayProvider && (
              <PillButton
                data-testid="lk-bar-codex-image-toggle"
                variant={codexImageEnabled ? "outline" : "ghost"}
                size="lg"
                className={cn(BAR_BUTTON, BAR_GHOST)}
                icon={Sparkles}
                aria-pressed={codexImageEnabled}
                loading={pending === "image"}
                disabled={busy}
                onClick={() => void toggleCodexImage()}
              >
                {codexImageEnabled
                  ? t("luchikey.bar.codexImageOn")
                  : t("luchikey.bar.codexImageOff")}
              </PillButton>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <PillButton
                  variant="ghost"
                  size="lg"
                  className={cn(BAR_BUTTON, BAR_GHOST, BAR_MORE)}
                  trailingIcon={ChevronDown}
                  loading={pending === "all"}
                  disabled={busy}
                >
                  {t("luchikey.bar.more")}
                </PillButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void switchAll("relay")}>
                  {t("luchikey.bar.allToRelay")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void switchAll("official")}>
                  {t("luchikey.bar.allToOfficial")}
                </DropdownMenuItem>
                {/* LuchiKey 版：控制台在应用自己的窗口里打开 */}
                {appId === "codex" && (
                  <DropdownMenuItem
                    onSelect={() => void openConsole("tutorialCodexImage")}
                  >
                    {t("luchikey.bar.codexImageTutorial")}
                    <AppWindow className="ml-auto h-3.5 w-3.5" aria-hidden />
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onSelect={() => void openConsole("dashboard")}
                >
                  {t("luchikey.bar.console")}
                  <AppWindow className="ml-auto h-3.5 w-3.5" aria-hidden />
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </section>

      <RelaySetupDialog
        open={setupOpen}
        onOpenChange={setSetupOpen}
        initialApp={appId}
        singleAppDefault
      />
    </>
  );
}
