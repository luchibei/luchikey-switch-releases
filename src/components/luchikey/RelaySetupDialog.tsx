import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  AppWindow,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  RotateCw,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  IconCircleButton,
  PillButton,
  RoundBadge,
  StatusPill,
  ToolMark,
} from "@/components/luchikey/kit";
import { useMountedRef } from "@/hooks/useMountedRef";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { appHas } from "@/config/appSpecs";
import { RELAY_APPS, type RelayAppId } from "@/config/edition";
import type { RelayAccountStatus, RelayApiKey } from "@/lib/api/relayAccount";
import type { ProvidersQueryData } from "@/lib/query/queries";
import {
  applyRelayKey,
  checkRelayKey,
  defaultClaudeRelaySelection,
  findRelayProvider,
  formatAppList,
  formatRelayKeyCheckError,
  isCodexRelayImageEnabled,
  resolveEffectiveRelayBaseUrl,
  type RelayKeyCheck,
} from "@/lib/luchikey/relay";
import {
  codexAllowsImageGeneration,
  isKeyExpiredByTime,
  maskKey,
  supportedTools,
  type CodexImageFallbackConfig,
} from "@/lib/luchikey/keyTools";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { isStudioManagedKey } from "@/lib/luchikey/studioKeys";
import { showDesktopRestartableToast } from "@/utils/desktopRestartToast";
import {
  extractErrorMessage,
  formatLocalSwitchError,
  translateLocalSwitchError,
} from "@/utils/errorUtils";
import { useOptionalRelayAccount } from "./account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "./account/accountQueries";
import {
  relayQueryKeys,
  usePublicSettings,
  useRelayGroups,
  useRelayKeys,
} from "./account/queries";
import { CreateKeyDialog } from "./keys/CreateKeyDialog";
import { useOpenRelayConsole } from "./useOpenRelayConsole";
import {
  notifySwitchResultExtras,
  showMultiDesktopRestartableToast,
  useAccountKeyContext,
  useRefreshTools,
  type AccountKeyContext,
} from "./useRelayActions";

/** 输入停下来这么久之后再去识别 Key，免得边粘贴边发请求 */
const CHECK_DEBOUNCE_MS = 500;
/** 比这还短的不可能是完整的 Key，不发请求 */
const MIN_KEY_LENGTH = 12;

type CheckState = { status: "idle" } | { status: "checking" } | RelayKeyCheck;

interface RelaySetupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 从哪个工具的页面打开的：默认勾选它 */
  initialApp: RelayAppId;
  /** 单工具换 Key 场景：当 Key 支持 initialApp 时默认只勾 initialApp，不静默连带勾选其他工具 */
  singleAppDefault?: boolean;
}

function defaultSelectionForKey(
  detectedApps: readonly RelayAppId[],
  initialApp: RelayAppId,
  singleAppDefault: boolean,
): RelayAppId[] {
  if (singleAppDefault && detectedApps.includes(initialApp)) {
    return [initialApp];
  }
  return defaultClaudeRelaySelection(detectedApps, initialApp);
}

const appNames = (apps: readonly RelayAppId[], language: string | undefined) =>
  formatAppList(
    apps.map((app) => APP_DISPLAY_NAME[app]),
    language,
  );

/**
 * 粘贴 API Key → 识别它能用于哪些工具 → 建好中转站卡片并切过去。
 * 识别只用来预选和提示，识别不出来（网络不通等）时仍然可以手动勾选后保存。
 */
export function RelaySetupDialog({
  open,
  onOpenChange,
  initialApp,
  singleAppDefault = true,
}: RelaySetupDialogProps) {
  const { t, i18n } = useTranslation();
  const openConsole = useOpenRelayConsole();
  const queryClient = useQueryClient();
  const relayAccount = useOptionalRelayAccount();
  const cachedStatus = queryClient.getQueryData<RelayAccountStatus>(
    relayQueryKeys.status,
  );
  const signedIn =
    relayAccount?.signedIn === true || cachedStatus?.signedIn === true;
  const [selected, setSelected] = useState<readonly RelayAppId[]>([initialApp]);
  const codexSelected = selected.includes("codex");
  const accountKeysQuery = useRelayKeys(open && signedIn);
  const accountGroupsQuery = useRelayGroups(open && signedIn);
  const publicSettings = usePublicSettings(
    open && signedIn && codexSelected,
  ).data;
  const codexFallback = useMemo<CodexImageFallbackConfig | undefined>(
    () =>
      publicSettings
        ? {
            enabled: publicSettings.codexImageFallbackEnabled,
            groupName: publicSettings.codexImageFallbackGroupName,
            price: publicSettings.codexImageFallbackPrice,
          }
        : undefined,
    [publicSettings],
  );
  const [createKeyOpen, setCreateKeyOpen] = useState(false);
  const accountKeyContext = useAccountKeyContext();
  const refresh = useRefreshTools();
  const mountedRef = useMountedRef();
  const keyInputId = useId();
  const codexImageId = useId();
  const activateId = useId();

  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [activate, setActivate] = useState(true);
  const [codexImageEnabled, setCodexImageEnabled] = useState(true);
  const [accountKeyInfo, setAccountKeyInfo] = useState<AccountKeyContext>({});
  const [hasExistingCodexRelay, setHasExistingCodexRelay] = useState(false);
  const [check, setCheck] = useState<CheckState>({ status: "idle" });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // 只认最后一次输入对应的识别结果
  const latestKey = useRef("");
  // 用户手动改过工具勾选或生图开关后，不再被自动识别结果覆盖
  const manualSelectionRef = useRef(false);
  const preserveInitialAppKeyRef = useRef<string | null>(null);
  const manualCodexImageRef = useRef(false);
  const initialCodexImageRef = useRef(true);
  const savingRef = useRef(false);

  // 每次打开都从头开始：不把上次粘贴的 Key 留在界面上；已有 Codex 中转站卡时继承当前生图开关状态
  useEffect(() => {
    if (!open) return;
    const codexData = queryClient.getQueryData<ProvidersQueryData>([
      "providers",
      "codex",
    ]);
    const existingCodex = codexData
      ? findRelayProvider("codex", codexData.providers)
      : undefined;
    setHasExistingCodexRelay(Boolean(existingCodex));
    setApiKey("");
    setShowKey(false);
    setSelected([initialApp]);
    setActivate(true);
    initialCodexImageRef.current = existingCodex
      ? isCodexRelayImageEnabled(existingCodex)
      : true;
    setCodexImageEnabled(initialCodexImageRef.current);
    setAccountKeyInfo({});
    setCheck({ status: "idle" });
    setSaving(false);
    setFormError(null);
    latestKey.current = "";
    manualSelectionRef.current = false;
    preserveInitialAppKeyRef.current = null;
    manualCodexImageRef.current = false;
    savingRef.current = false;
  }, [open, initialApp, queryClient]);

  const trimmedKey = apiKey.trim();

  const usableAccountKeys = useMemo(() => {
    if (!signedIn || !accountKeysQuery.data) return [];
    const groups = accountGroupsQuery.data ?? [];
    return accountKeysQuery.data
      .filter(
        (key) =>
          !isStudioManagedKey(key) &&
          key.status === "active" &&
          !isKeyExpiredByTime(key),
      )
      .map((key) => {
        const tools = groups.length > 0 ? supportedTools(key, groups) : [];
        const codexImage =
          codexSelected && groups.length > 0
            ? codexAllowsImageGeneration(key, groups, codexFallback)
            : undefined;
        return {
          key,
          tools,
          matchesInitial: tools.length === 0 || tools.includes(initialApp),
          codexImage,
        };
      })
      .sort((a, b) => Number(b.matchesInitial) - Number(a.matchesInitial));
  }, [
    signedIn,
    accountKeysQuery.data,
    accountGroupsQuery.data,
    initialApp,
    codexSelected,
    codexFallback,
  ]);

  const handleChangeKey = (
    value: string,
    tools: readonly RelayAppId[] = [],
  ) => {
    setFormError(null);
    setApiKey(value);
    const nextKey = value.trim();
    if (nextKey === trimmedKey) return;

    // 换 Key 时只保留用户的选择，识别失败时不能沿用上一把 Key 的能力。
    latestKey.current = nextKey;
    const incompatible = tools.length > 0 && !tools.includes(initialApp);
    preserveInitialAppKeyRef.current = incompatible ? nextKey : null;
    if (!manualSelectionRef.current) {
      setSelected(
        tools.length && !incompatible
          ? defaultSelectionForKey(tools, initialApp, singleAppDefault)
          : [initialApp],
      );
    }
    if (!manualCodexImageRef.current) {
      setCodexImageEnabled(initialCodexImageRef.current);
    }
  };

  useEffect(() => {
    let cancelled = false;
    latestKey.current = open ? trimmedKey : "";
    setAccountKeyInfo({});
    if (!open || trimmedKey.length < MIN_KEY_LENGTH) {
      setCheck({ status: "idle" });
      return () => {
        cancelled = true;
      };
    }
    setCheck({ status: "checking" });
    const accountOrigin = queryClient.getQueryData<RelayAccountStatus>(
      relayQueryKeys.status,
    )?.effectiveOrigin;
    const timer = setTimeout(() => {
      void checkRelayKey(trimmedKey, accountOrigin)
        .then((result) => {
          if (cancelled || latestKey.current !== trimmedKey) return;
          setCheck(result);
          if (
            !manualSelectionRef.current &&
            preserveInitialAppKeyRef.current !== trimmedKey &&
            result.status === "ok" &&
            result.apps.length > 0
          ) {
            setSelected(
              defaultSelectionForKey(result.apps, initialApp, singleAppDefault),
            );
          }
          if (result.status === "ok") {
            void accountKeyContext(trimmedKey)
              .then((ctx) => {
                if (cancelled || latestKey.current !== trimmedKey) return;
                setAccountKeyInfo(ctx);
                if (
                  !manualCodexImageRef.current &&
                  ctx.codexAllowImageGeneration !== undefined
                ) {
                  setCodexImageEnabled(ctx.codexAllowImageGeneration);
                }
              })
              .catch(() => {
                // 查账号分组上下文失败时保持默认即可
              });
          }
        })
        .catch((err) => {
          if (cancelled || latestKey.current !== trimmedKey) return;
          setCheck({
            status: "error",
            message: extractErrorMessage(err) || String(err),
          });
        });
    }, CHECK_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    open,
    trimmedKey,
    initialApp,
    singleAppDefault,
    accountKeyContext,
    queryClient,
  ]);

  const toggleApp = (app: RelayAppId, checked: boolean) => {
    manualSelectionRef.current = true;
    setFormError(null);
    setSelected((current) =>
      RELAY_APPS.filter((item) =>
        item === app ? checked : current.includes(item),
      ),
    );
  };

  const detectedApps = check.status === "ok" ? check.apps : null;

  const handleSave = async () => {
    if (savingRef.current || saving) return;
    if (!trimmedKey) {
      setFormError(t("luchikey.setup.needKey"));
      return;
    }
    if (selected.length === 0) {
      setFormError(t("luchikey.setup.needApp"));
      return;
    }
    setFormError(null);
    savingRef.current = true;
    setSaving(true);
    const sessionTarget = captureProfileTarget(queryClient);
    try {
      // 识别还没出结果（刚粘贴就点了保存）：等这一次识别，不拿默认模型去建卡；
      // 若用户没手动改过勾选且识别出能用的工具，按识别结果来
      const accountOrigin = queryClient.getQueryData<RelayAccountStatus>(
        relayQueryKeys.status,
      )?.effectiveOrigin;
      let verified: CheckState = check;
      let apps = selected;
      if (verified.status === "idle" || verified.status === "checking") {
        verified = await checkRelayKey(trimmedKey, accountOrigin);
        if (!isSameSessionTarget(queryClient, sessionTarget)) return;
        if (
          !manualSelectionRef.current &&
          preserveInitialAppKeyRef.current !== trimmedKey &&
          verified.status === "ok" &&
          verified.apps.length > 0
        ) {
          apps = defaultSelectionForKey(
            verified.apps,
            initialApp,
            singleAppDefault,
          );
          if (latestKey.current === trimmedKey) {
            setSelected(apps);
          }
        }
        if (latestKey.current === trimmedKey) {
          setCheck(verified);
        }
      }
      if (verified.status === "invalid") {
        setFormError(t("luchikey.setup.invalidKey"));
        return;
      }
      if (verified.status === "rejected") {
        setFormError(formatRelayKeyCheckError(t, verified));
        return;
      }
      const keyContext = await accountKeyContext(trimmedKey);
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;
      const resolvedCodexImage = apps.includes("codex")
        ? !manualCodexImageRef.current &&
          keyContext.codexAllowImageGeneration !== undefined
          ? keyContext.codexAllowImageGeneration
          : !manualCodexImageRef.current &&
              keyContext.codexAllowImageGeneration === undefined &&
              hasExistingCodexRelay
            ? undefined
            : codexImageEnabled
        : undefined;
      const verifiedOrigin =
        verified.status === "ok"
          ? (verified.relayOrigin ?? accountOrigin)
          : accountOrigin;
      const results = await applyRelayKey({
        apiKey: trimmedKey,
        apps,
        activate,
        models: verified.status === "ok" ? verified.models : undefined,
        catalog: verified.status === "ok" ? verified.catalog : undefined,
        // 是当前账号里的 Key 时按它的分组定请求地址；回退/账号有效域同步切到对应可用域
        baseUrl: resolveEffectiveRelayBaseUrl(
          keyContext.baseUrl,
          verifiedOrigin,
        ),
        relayOrigin: verifiedOrigin,
        codexAllowImageGeneration: resolvedCodexImage,
      });

      await refresh(
        results.map((result) => ({
          appId: result.appId,
          providerId: result.providerId,
        })),
      );
      if (!isSameSessionTarget(queryClient, sessionTarget)) return;

      const succeeded = results.filter((result) => result.ok);
      const failed = results.filter((result) => !result.ok);
      for (const result of failed) {
        const rawError = result.needsRouting
          ? t("luchikey.setup.desktopNeedsRouting", {
              defaultValue:
                "Claude Desktop 当前卡片包含非 Claude 模型路由映射。请先在 Claude Desktop 开启「本地路由模式」，再应用此 Key。",
            })
          : result.error
            ? translateLocalSwitchError(result.error, t) || result.error
            : t("common.unknown");
        const errorText = result.savedBeforeSwitchError
          ? t("luchikey.setup.savedPartialSwitchFailed", {
              error: rawError,
              defaultValue: "配置已保存，但切换失败：{{error}}",
            })
          : rawError;
        toast.error(
          t("luchikey.setup.failed", {
            app: APP_DISPLAY_NAME[result.appId],
            error: errorText,
          }),
          { duration: 8000, closeButton: true },
        );
      }
      if (succeeded.length > 0) {
        const apps = appNames(
          succeeded.map((result) => result.appId),
          i18n.language,
        );
        const restartableApps = succeeded
          .map((result) => result.appId)
          .filter((a) => appHas(a, "desktopApp"));
        if (activate && restartableApps.length === 1) {
          showDesktopRestartableToast({
            app: restartableApps[0],
            message: t("luchikey.setup.switched", { apps }),
            t,
            options: {
              description: t("luchikey.switch.restartHint"),
              duration: 6000,
              closeButton: true,
            },
            queryClient,
          });
        } else if (activate && restartableApps.length > 1) {
          showMultiDesktopRestartableToast({
            apps: restartableApps,
            message: t("luchikey.setup.switched", { apps }),
            t,
            options: {
              description: t("luchikey.switch.restartHint"),
              duration: 6000,
              closeButton: true,
            },
            queryClient,
          });
        } else {
          toast.success(
            activate
              ? t("luchikey.setup.switched", { apps })
              : t("luchikey.setup.saved", { apps }),
            {
              description: activate
                ? t("luchikey.switch.restartHint")
                : undefined,
              duration: 6000,
              closeButton: true,
            },
          );
        }
        notifySwitchResultExtras(succeeded, t);
        if (verified.status === "error") {
          toast.warning(t("luchikey.relayFlows.uncheckedKey"), {
            duration: 12000,
            closeButton: true,
          });
        }
      }
      if (failed.length === 0) {
        onOpenChange(false);
      }
    } catch (err) {
      if (
        mountedRef.current &&
        isSameSessionTarget(queryClient, sessionTarget)
      ) {
        setFormError(formatLocalSwitchError(err, t) || String(err));
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => !saving && onOpenChange(next)}
      >
        <DialogContent className="max-w-md" data-testid="relay-setup-dialog">
          <DialogHeader className="flex-row items-center gap-3.5">
            <RoundBadge tone="blue" size={44} icon={KeyRound} />
            <div className="min-w-0 space-y-0.5">
              <DialogTitle className="text-[18px] font-extrabold leading-6 tracking-[-0.01em] text-[var(--lk-ink-1)]">
                {t("luchikey.setup.title")}
              </DialogTitle>
              <DialogDescription className="text-[13px] leading-[19px] text-[var(--lk-ink-2)]">
                {t("luchikey.setup.description")}
              </DialogDescription>
            </div>
          </DialogHeader>

          <form
            className="flex min-h-0 flex-auto flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSave();
            }}
          >
            <div className="min-h-0 flex-auto space-y-4 overflow-y-auto px-6 py-2">
              {signedIn && (
                <div
                  className="space-y-2 rounded-xl border border-[var(--lk-line)] bg-[var(--lk-fill)] p-3"
                  data-testid="relay-setup-account-keys"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-bold text-[var(--lk-ink-1)]">
                      {t("luchikey.relayFlows.accountKeysTitle", {
                        defaultValue: "从当前账号快速选择",
                      })}
                    </span>
                    <PillButton
                      type="button"
                      variant="outline"
                      size="sm"
                      icon={Plus}
                      disabled={saving}
                      data-testid="relay-setup-create-key-btn"
                      onClick={() => {
                        if (relayAccount) {
                          setCreateKeyOpen(true);
                        } else {
                          void openConsole("keys");
                        }
                      }}
                    >
                      {t("luchikey.relayFlows.createKeyQuick", {
                        defaultValue: "一键新建 Key",
                      })}
                    </PillButton>
                  </div>
                  {accountKeysQuery.isLoading ? (
                    <p className="m-0 flex items-center gap-1.5 text-[12px] text-[var(--lk-ink-3)]">
                      <Loader2 className="h-3 w-3 motion-safe:animate-spin" />
                      {t("luchikey.relayFlows.loadingAccountKeys", {
                        defaultValue: "正在读取账号已有 Key…",
                      })}
                    </p>
                  ) : accountKeysQuery.isError ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--lk-danger-fg)]">
                      <span className="min-w-0 flex-1">
                        {relayErrorMessage(t, accountKeysQuery.error)}
                      </span>
                      <PillButton
                        type="button"
                        variant="outline"
                        size="sm"
                        icon={RotateCw}
                        disabled={saving}
                        onClick={() => void accountKeysQuery.refetch()}
                      >
                        {t("luchikey.home.retry")}
                      </PillButton>
                    </div>
                  ) : usableAccountKeys.length > 0 ? (
                    <div className="flex max-h-32 flex-col gap-1.5 overflow-y-auto">
                      {usableAccountKeys.map(
                        ({ key: item, tools, matchesInitial, codexImage }) => {
                          const active = trimmedKey === item.key;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              disabled={saving}
                              onClick={() => handleChangeKey(item.key, tools)}
                              className={cn(
                                "flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-[12.5px] motion-safe:transition-colors",
                                active
                                  ? "border-[var(--lk-link)] bg-[var(--lk-selected)] text-[var(--lk-ink-1)]"
                                  : "border-[var(--lk-line)] bg-[var(--lk-page)] text-[var(--lk-ink-1)] hover:border-[var(--lk-line-strong)]",
                              )}
                            >
                              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                                <span className="truncate font-semibold">
                                  {item.name}
                                </span>
                                {!matchesInitial && (
                                  <StatusPill tone="warn" size="sm">
                                    {t("luchikey.setup.notForApp", {
                                      app: APP_DISPLAY_NAME[initialApp],
                                    })}
                                  </StatusPill>
                                )}
                                {codexImage === true && (
                                  <StatusPill tone="ok" size="sm">
                                    {t("luchikey.tools.codexImageBadge")}
                                  </StatusPill>
                                )}
                                {codexImage === false && (
                                  <StatusPill tone="off" size="sm">
                                    {t(
                                      "luchikey.tools.codexImageTextOnlyBadge",
                                    )}
                                  </StatusPill>
                                )}
                              </span>
                              <span className="shrink-0 font-mono text-[11.5px] text-[var(--lk-ink-3)]">
                                {maskKey(item.key)}
                              </span>
                            </button>
                          );
                        },
                      )}
                    </div>
                  ) : (
                    <p className="m-0 text-[12px] text-[var(--lk-ink-2)]">
                      {t("luchikey.relayFlows.noAccountKeysHint", {
                        defaultValue:
                          "账号里暂无可用 Key，可点击右上角「一键新建 Key」直接创建。",
                      })}
                    </p>
                  )}
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor={keyInputId} className={FIELD_LABEL_CLASS}>
                    {t("luchikey.setup.apiKeyLabel")}
                  </Label>
                  <PillButton
                    variant="link"
                    // 文字和下面输入框的右边对齐，悬停底往外伸
                    className="-me-4"
                    trailingIcon={AppWindow}
                    disabled={saving}
                    // LuchiKey 版：控制台在应用自己的窗口里打开
                    onClick={() => void openConsole("keys")}
                  >
                    {t("luchikey.setup.getKey")}
                  </PillButton>
                </div>
                <div className="relative">
                  <Input
                    id={keyInputId}
                    type={showKey ? "text" : "password"}
                    value={apiKey}
                    placeholder={t("luchikey.setup.apiKeyPlaceholder")}
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={
                      check.status === "invalid" || check.status === "rejected"
                    }
                    className={cn(FIELD_CLASS, "h-11 pe-12 font-mono")}
                    disabled={saving}
                    autoFocus
                    onChange={(event) => handleChangeKey(event.target.value)}
                  />
                  <IconCircleButton
                    variant="ghost"
                    size={36}
                    // 输入框本身是浅灰底：悬停底再深一档才看得出来
                    className="absolute end-1 top-1/2 -translate-y-1/2 hover:bg-[var(--lk-fill-hover)]"
                    icon={showKey ? EyeOff : Eye}
                    disabled={saving}
                    aria-label={
                      showKey
                        ? t("luchikey.setup.hideKey")
                        : t("luchikey.setup.showKey")
                    }
                    onClick={() => setShowKey((value) => !value)}
                  />
                </div>
                <KeyCheckLine check={check} />
              </div>

              <fieldset className="space-y-2">
                <legend className={cn(FIELD_LABEL_CLASS, "mb-2")}>
                  {t("luchikey.setup.appsLabel")}
                </legend>
                {RELAY_APPS.map((app) => (
                  <AppOption
                    key={app}
                    app={app}
                    checked={selected.includes(app)}
                    disabled={saving}
                    notInKey={
                      detectedApps !== null &&
                      detectedApps.length > 0 &&
                      !detectedApps.includes(app)
                    }
                    onCheckedChange={(checked) => toggleApp(app, checked)}
                  />
                ))}
              </fieldset>

              {selected.includes("codex") && (
                <div className="space-y-1">
                  <div className="flex min-h-9 items-center justify-between gap-3">
                    <Label
                      htmlFor={codexImageId}
                      className="text-[13.5px] font-medium leading-5 text-[var(--lk-ink-2)]"
                    >
                      {t("luchikey.setup.codexImage")}
                    </Label>
                    <Switch
                      id={codexImageId}
                      checked={codexImageEnabled}
                      disabled={saving}
                      onCheckedChange={(checked) => {
                        manualCodexImageRef.current = true;
                        setCodexImageEnabled(checked);
                      }}
                    />
                  </div>
                  {accountKeyInfo.codexAllowImageGeneration === false &&
                    codexImageEnabled && (
                      <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-status-warn-fg)]">
                        {t("luchikey.setup.codexImageTextOnlyWarn")}
                      </p>
                    )}
                  {accountKeyInfo.codexImageFallbackVia &&
                    accountKeyInfo.codexImageFallbackGroupName &&
                    codexImageEnabled && (
                      <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
                        {accountKeyInfo.codexImageFallbackPrice &&
                        accountKeyInfo.codexImageFallbackPrice > 0
                          ? t(
                              "luchikey.tools.codexImageFallbackHintWithPrice",
                              {
                                group:
                                  accountKeyInfo.codexImageFallbackGroupName,
                                price: accountKeyInfo.codexImageFallbackPrice,
                                defaultValue: `跨分组生图：${accountKeyInfo.codexImageFallbackGroupName}（$${accountKeyInfo.codexImageFallbackPrice}/次）`,
                              },
                            )
                          : t("luchikey.tools.codexImageFallbackHint", {
                              group: accountKeyInfo.codexImageFallbackGroupName,
                              defaultValue: `跨分组生图：${accountKeyInfo.codexImageFallbackGroupName}`,
                            })}
                      </p>
                    )}
                </div>
              )}

              <div className="flex min-h-9 items-center justify-between gap-3">
                <Label
                  htmlFor={activateId}
                  className="text-[13.5px] font-medium leading-5 text-[var(--lk-ink-2)]"
                >
                  {t("luchikey.setup.activate")}
                </Label>
                <Switch
                  id={activateId}
                  checked={activate}
                  disabled={saving}
                  onCheckedChange={setActivate}
                />
              </div>

              {formError && (
                <p
                  role="alert"
                  className="text-[12.5px] font-semibold leading-[18px] text-[var(--lk-danger-fg)]"
                >
                  {formError}
                </p>
              )}
            </div>

            <DialogFooter>
              <PillButton
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => onOpenChange(false)}
              >
                {t("luchikey.setup.cancel")}
              </PillButton>
              <PillButton type="submit" variant="primary" loading={saving}>
                {saving
                  ? t("luchikey.setup.saving")
                  : activate
                    ? t("luchikey.setup.save")
                    : t("luchikey.setup.saveOnly")}
              </PillButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {signedIn && relayAccount && (
        <CreateKeyDialog
          open={createKeyOpen}
          onOpenChange={setCreateKeyOpen}
          groups={accountGroupsQuery.data ?? []}
          groupsLoading={accountGroupsQuery.isLoading}
          onCreated={(created?: RelayApiKey) => {
            void queryClient.invalidateQueries({
              queryKey: relayQueryKeys.keys,
            });
            if (created?.key) {
              const groups = accountGroupsQuery.data ?? [];
              const tools =
                groups.length > 0 ? supportedTools(created, groups) : [];
              handleChangeKey(created.key, tools);
              setCreateKeyOpen(false);
            }
          }}
        />
      )}
    </>
  );
}

interface AppOptionProps {
  app: RelayAppId;
  checked: boolean;
  disabled?: boolean;
  /** 识别出这把 Key 的分组里没有这个工具能用的模型 */
  notInKey: boolean;
  onCheckedChange: (checked: boolean) => void;
}

/** 「用于这些工具」里的一行：勾选框 + 工具标志 + 名字，选中时整行浅蓝。 */
function AppOption({
  app,
  checked,
  disabled = false,
  notInKey,
  onCheckedChange,
}: AppOptionProps) {
  const { t } = useTranslation();
  const name = APP_DISPLAY_NAME[app];
  return (
    <label className="lk-row flex min-h-[52px] cursor-pointer items-center gap-3 px-3.5 py-2 has-[:checked]:bg-[var(--lk-selected)]">
      <Checkbox
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        aria-label={name}
      />
      <ToolMark app={app} size={32} />
      <span className="min-w-0">
        <span className="block text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
          {name}
        </span>
        {notInKey && (
          <span className="block text-[12px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.setup.notForApp", { app: name })}
          </span>
        )}
      </span>
    </label>
  );
}

/** Key 输入框下面的一行状态：识别中、识别结果或出错原因。 */
function KeyCheckLine({ check }: { check: CheckState }) {
  const { t, i18n } = useTranslation();
  if (check.status === "idle") return null;

  const base = "text-[12.5px] leading-[18px]";
  if (check.status === "checking") {
    return (
      <p
        className={cn(base, "flex items-center gap-1.5 text-[var(--lk-ink-3)]")}
      >
        <Loader2
          className="h-3 w-3 motion-safe:animate-spin"
          aria-hidden="true"
        />
        {t("luchikey.setup.detecting")}
      </p>
    );
  }
  if (check.status === "invalid") {
    return (
      <p
        role="alert"
        className={cn(base, "font-semibold text-[var(--lk-danger-fg)]")}
      >
        {t("luchikey.setup.invalidKey")}
      </p>
    );
  }
  if (check.status === "rejected") {
    return (
      <p
        role="alert"
        className={cn(base, "font-semibold text-[var(--lk-danger-fg)]")}
      >
        {formatRelayKeyCheckError(t, check)}
      </p>
    );
  }
  if (check.status === "error") {
    return (
      <p className={cn(base, "text-[var(--lk-status-warn-fg)]")}>
        {t("luchikey.setup.detectFailed", {
          error: formatRelayKeyCheckError(t, check),
        })}
      </p>
    );
  }
  if (check.apps.length === 0) {
    return (
      <p className={cn(base, "text-[var(--lk-ink-2)]")}>
        {t("luchikey.setup.detectedNone")}
      </p>
    );
  }
  return (
    <p className={cn(base, "font-semibold text-[var(--lk-status-ok-fg)]")}>
      {t("luchikey.setup.detected", {
        apps: appNames(check.apps, i18n.language),
      })}
    </p>
  );
}
