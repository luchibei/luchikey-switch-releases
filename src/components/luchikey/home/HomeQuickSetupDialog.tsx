import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Check, KeyRound, Plus, RotateCw } from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  DialogActions,
  DialogHeading,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  FormErrorAlert,
  NARROW_DIALOG_CLASS,
  PillButton,
  SegmentedSwitch,
  StatusPill,
} from "@/components/luchikey/kit";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { RelayAppId } from "@/config/edition";
import {
  relayAccountApi,
  type RelayApiKey,
  type RelayGroup,
} from "@/lib/api/relayAccount";
import type { RelayGroupRates } from "@/lib/api/relayPricing";
import {
  codexAllowsImageGeneration,
  groupAllowsImageGeneration,
  groupTools,
  isKeyExpiredByTime,
  maskKey,
  relayBaseUrlFor,
  supportedTools,
  type CodexImageFallbackConfig,
} from "@/lib/luchikey/keyTools";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { isStudioManagedKey } from "@/lib/luchikey/studioKeys";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { extractErrorMessage } from "@/utils/errorUtils";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import {
  relayQueryKeys,
  usePublicSettings,
  useRelayStatus,
} from "../account/queries";
import { GroupSelector } from "../keys/GroupSelector";
import { keyGroupText } from "../keys/keyRowModel";
import { useApplyRelayKey } from "../useRelayActions";

const MAX_KEY_NAME_LENGTH = 100;

type SetupTab = "pick" | "create";

export interface HomeQuickSetupDialogProps {
  appId: RelayAppId | null;
  currentKey?: string;
  keys: readonly RelayApiKey[];
  groups: readonly RelayGroup[];
  groupRates?: RelayGroupRates;
  loading: boolean;
  loadError: unknown;
  keysLoading?: boolean;
  groupsLoading?: boolean;
  keysError?: unknown;
  groupsError?: unknown;
  preferImageKey?: boolean;
  onRetry: () => void;
  onOpenKeysPage: () => void;
  onOpenChange: (open: boolean) => void;
}

export function pickInitialKeyId(
  compatibleKeys: readonly RelayApiKey[],
  groups: readonly RelayGroup[],
  appId: RelayAppId,
  preferImageKey: boolean | undefined,
  currentKey: string | undefined,
  fallback?: CodexImageFallbackConfig,
): number | null {
  if (appId === "codex" && preferImageKey) {
    const firstImage = compatibleKeys.find(
      (k) => codexAllowsImageGeneration(k, groups, fallback) === true,
    );
    if (firstImage) return firstImage.id;
  }
  const matched = currentKey
    ? compatibleKeys.find((k) => k.key === currentKey)
    : undefined;
  return (matched ?? compatibleKeys[0])?.id ?? null;
}

/** 已登录状态点击首页「配置中转站」后弹出：选一把可用 Key 或当场新建并切到中转站，1 步闭环。 */
export function HomeQuickSetupDialog(props: HomeQuickSetupDialogProps) {
  const { appId, onOpenChange } = props;
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [createView, setCreateView] = useState(false);
  const dialogLabel = appId
    ? t("luchikey.tools.quickSetupTitle", { app: APP_DISPLAY_NAME[appId] })
    : undefined;

  return (
    <Dialog
      open={appId !== null}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        role="dialog"
        aria-label={dialogLabel}
        className={createView ? "max-w-[560px]" : NARROW_DIALOG_CLASS}
        data-testid="lk-home-quick-setup-dialog"
        onEscapeKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229 || busy) {
            event.preventDefault();
          }
        }}
      >
        {appId && (
          <QuickSetupBody
            key={appId}
            {...props}
            appId={appId}
            onBusy={setBusy}
            onCreateViewChange={setCreateView}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function QuickSetupBody({
  appId,
  currentKey,
  keys,
  groups,
  groupRates,
  loading,
  loadError,
  keysLoading,
  groupsLoading,
  keysError,
  groupsError,
  preferImageKey = false,
  onRetry,
  onOpenKeysPage,
  onOpenChange,
  onBusy,
  onCreateViewChange,
}: Omit<HomeQuickSetupDialogProps, "appId"> & {
  appId: RelayAppId;
  onBusy: (busy: boolean) => void;
  onCreateViewChange: (isCreateView: boolean) => void;
}) {
  const { t } = useTranslation();
  const appName = APP_DISPLAY_NAME[appId];
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const applyKey = useApplyRelayKey();
  const nameId = useId();
  const mountedRef = useRef(true);
  const submittingRef = useRef(false);

  const relayStatus = useRelayStatus();
  const effectiveOrigin = relayStatus.data?.effectiveOrigin;
  const publicSettings = usePublicSettings(appId === "codex").data;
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

  const compatibleKeys = useMemo(() => {
    const filtered = keys.filter(
      (key) =>
        !isStudioManagedKey(key) &&
        key.status === "active" &&
        !isKeyExpiredByTime(key) &&
        supportedTools(key, groups).includes(appId),
    );
    if (appId !== "codex" || !preferImageKey) return filtered;
    return [...filtered].sort((a, b) => {
      const aImg =
        codexAllowsImageGeneration(a, groups, codexFallback) === true ? 0 : 1;
      const bImg =
        codexAllowsImageGeneration(b, groups, codexFallback) === true ? 0 : 1;
      return aImg - bImg;
    });
  }, [keys, groups, appId, preferImageKey, codexFallback]);
  const compatibleGroups = useMemo(() => {
    const filtered = groups.filter((group) =>
      groupTools(group).includes(appId),
    );
    if (appId !== "codex" || !preferImageKey) return filtered;
    return [...filtered].sort((a, b) => {
      const aImg =
        a.allowImageGeneration ||
        (a.platform.trim().toLowerCase() === "openai" &&
          codexFallback?.enabled === true)
          ? 0
          : 1;
      const bImg =
        b.allowImageGeneration ||
        (b.platform.trim().toLowerCase() === "openai" &&
          codexFallback?.enabled === true)
          ? 0
          : 1;
      return aImg - bImg;
    });
  }, [groups, appId, preferImageKey, codexFallback]);

  const effectiveKeysLoading = keysLoading ?? loading;
  const effectiveGroupsLoading = groupsLoading ?? loading;
  const effectiveKeysError =
    keysError !== undefined ? keysError : keys.length === 0 ? loadError : null;
  const effectiveGroupsError =
    groupsError !== undefined
      ? groupsError
      : groups.length === 0
        ? loadError
        : null;

  const hasCompatibleImageKey =
    appId === "codex" &&
    compatibleKeys.some(
      (k) => codexAllowsImageGeneration(k, groups, codexFallback) === true,
    );
  const hasImageGroup =
    appId === "codex" &&
    compatibleGroups.some(
      (g) =>
        g.allowImageGeneration ||
        (g.platform.trim().toLowerCase() === "openai" &&
          codexFallback?.enabled === true),
    );
  const preferCreateImageKey =
    appId === "codex" &&
    preferImageKey &&
    !effectiveKeysLoading &&
    !effectiveKeysError &&
    !hasCompatibleImageKey &&
    hasImageGroup;

  const userSwitchedTabRef = useRef(false);
  const [tab, setTab] = useState<SetupTab>(() =>
    preferCreateImageKey ? "create" : "pick",
  );
  const [selectedKeyId, setSelectedKeyId] = useState<number | null>(() =>
    pickInitialKeyId(
      compatibleKeys,
      groups,
      appId,
      preferImageKey,
      currentKey,
      codexFallback,
    ),
  );
  const [selectedGroupId, setSelectedGroupId] = useState<string>(() =>
    compatibleGroups[0] ? String(compatibleGroups[0].id) : "",
  );
  const [keyName, setKeyName] = useState(appName);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const createdKeyRef = useRef<RelayApiKey | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onBusy(false);
    };
  }, [onBusy]);

  useEffect(() => {
    if (
      selectedKeyId !== null &&
      compatibleKeys.some((k) => k.id === selectedKeyId)
    ) {
      return;
    }
    setSelectedKeyId(
      pickInitialKeyId(
        compatibleKeys,
        groups,
        appId,
        preferImageKey,
        currentKey,
        codexFallback,
      ),
    );
  }, [
    compatibleKeys,
    groups,
    appId,
    preferImageKey,
    currentKey,
    codexFallback,
    selectedKeyId,
  ]);

  useEffect(() => {
    if (userSwitchedTabRef.current) return;
    if (
      !effectiveKeysLoading &&
      !effectiveKeysError &&
      compatibleKeys.length === 0 &&
      tab === "pick"
    ) {
      setTab("create");
    } else if (
      !effectiveKeysLoading &&
      !effectiveKeysError &&
      !effectiveGroupsLoading &&
      preferCreateImageKey &&
      tab === "pick"
    ) {
      setTab("create");
    }
  }, [
    effectiveKeysLoading,
    effectiveGroupsLoading,
    effectiveKeysError,
    compatibleKeys.length,
    preferCreateImageKey,
    tab,
  ]);

  useEffect(() => {
    if (
      selectedGroupId &&
      compatibleGroups.some((g) => String(g.id) === selectedGroupId)
    ) {
      return;
    }
    setSelectedGroupId(
      compatibleGroups[0] ? String(compatibleGroups[0].id) : "",
    );
  }, [compatibleGroups, selectedGroupId]);

  const selectedKey =
    compatibleKeys.find((k) => k.id === selectedKeyId) ?? compatibleKeys[0];

  const applyExisting = async () => {
    if (!selectedKey || submittingRef.current || submitting) return;
    setError(null);
    submittingRef.current = true;
    setSubmitting(true);
    onBusy(true);
    const target = captureProfileTarget(queryClient);
    try {
      const results = await applyKey({
        apiKey: selectedKey.key,
        apps: [appId],
        baseUrl: relayBaseUrlFor(selectedKey, groups, effectiveOrigin),
        codexAllowImageGeneration:
          appId === "codex"
            ? codexAllowsImageGeneration(selectedKey, groups, codexFallback)
            : undefined,
      });
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      if (results.every((r) => r.ok)) {
        onOpenChange(false);
      } else {
        const failed = results.find((r) => !r.ok);
        const detail =
          failed?.error === "invalid"
            ? t("luchikey.setup.invalidKey")
            : failed?.needsRouting
              ? t("luchikey.setup.desktopNeedsRouting", {
                  defaultValue:
                    "Claude Desktop 当前卡片包含非 Claude 模型路由映射。请先在 Claude Desktop 开启「本地路由模式」，再应用此 Key。",
                })
              : failed?.error ||
                t("luchikey.setup.failed", {
                  app: appName,
                  error: t("common.unknown"),
                });
        setError(detail);
      }
    } catch (err) {
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      setError(
        t("luchikey.setup.failed", {
          app: appName,
          error: extractErrorMessage(err) || String(err),
        }),
      );
    } finally {
      submittingRef.current = false;
      onBusy(false);
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const createAndApply = async () => {
    if (submittingRef.current || submitting) return;
    if (!keyName.trim()) {
      setError(t("luchikey.keys.needName"));
      return;
    }
    if (!selectedGroupId) {
      setError(t("luchikey.keys.needGroup"));
      return;
    }
    setError(null);
    submittingRef.current = true;
    setSubmitting(true);
    onBusy(true);
    const target = captureProfileTarget(queryClient);
    try {
      const reusingCreatedKey = createdKeyRef.current !== null;
      let created: RelayApiKey;
      try {
        created =
          createdKeyRef.current ??
          (await relayAccountApi.createKey({
            name: keyName.trim(),
            groupId: Number(selectedGroupId),
            quota: null,
            expiresInDays: null,
            requestId,
          }));
      } catch (err) {
        if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
          return;
        }
        reportError(err);
        setError(
          t("luchikey.keys.createFailed", { error: relayErrorMessage(t, err) }),
        );
        return;
      }
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      if (!reusingCreatedKey) {
        createdKeyRef.current = created;
        void queryClient.invalidateQueries({ queryKey: relayQueryKeys.keys });
        void queryClient.invalidateQueries({
          queryKey: relayQueryKeys.dashboard,
        });
        toast.success(t("luchikey.keys.created", { name: created.name }));
      }

      const chosenGroup = compatibleGroups.find(
        (g) => String(g.id) === selectedGroupId,
      );
      let results;
      try {
        results = await applyKey({
          apiKey: created.key,
          apps: [appId],
          baseUrl: relayBaseUrlFor(created, groups, effectiveOrigin),
          codexAllowImageGeneration:
            appId === "codex"
              ? (codexAllowsImageGeneration(created, groups, codexFallback) ??
                (chosenGroup?.platform.trim().toLowerCase() === "openai" &&
                codexFallback?.enabled === true
                  ? true
                  : groupAllowsImageGeneration(chosenGroup)))
              : undefined,
        });
      } catch (err) {
        if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
          return;
        }
        setError(
          t("luchikey.setup.failed", {
            app: appName,
            error: extractErrorMessage(err) || String(err),
          }),
        );
        return;
      }
      if (!mountedRef.current || !isSameSessionTarget(queryClient, target)) {
        return;
      }
      if (results.every((r) => r.ok)) {
        createdKeyRef.current = null;
        onOpenChange(false);
      } else {
        const failed = results.find((r) => !r.ok);
        const detail =
          failed?.error === "invalid"
            ? t("luchikey.setup.invalidKey")
            : failed?.needsRouting
              ? t("luchikey.setup.desktopNeedsRouting", {
                  defaultValue:
                    "Claude Desktop 当前卡片包含非 Claude 模型路由映射。请先在 Claude Desktop 开启「本地路由模式」，再应用此 Key。",
                })
              : failed?.error ||
                t("luchikey.setup.failed", {
                  app: appName,
                  error: t("common.unknown"),
                });
        setError(detail);
      }
    } finally {
      submittingRef.current = false;
      onBusy(false);
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const openManageKeys = () => {
    onOpenChange(false);
    onOpenKeysPage();
  };

  const showKeysLoading =
    effectiveKeysLoading && keys.length === 0 && tab === "pick";
  const showGroupsLoading =
    effectiveGroupsLoading &&
    groups.length === 0 &&
    (tab === "create" || compatibleKeys.length === 0);
  const showAnyLoading = showKeysLoading || showGroupsLoading;

  const activeLoadError =
    tab === "pick" && keys.length === 0 && effectiveKeysError
      ? effectiveKeysError
      : (tab === "create" || compatibleKeys.length === 0) &&
          groups.length === 0 &&
          effectiveGroupsError
        ? effectiveGroupsError
        : Boolean(loadError) && keys.length === 0 && groups.length === 0
          ? loadError
          : null;
  const showLoadProblem = Boolean(activeLoadError);
  const isCreateView =
    !showAnyLoading &&
    !showLoadProblem &&
    !(tab === "pick" && compatibleKeys.length > 0) &&
    compatibleGroups.length > 0;

  useEffect(() => {
    onCreateViewChange(isCreateView);
    return () => onCreateViewChange(false);
  }, [isCreateView, onCreateViewChange]);

  return (
    <form
      className="flex min-h-0 flex-auto flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (showAnyLoading || showLoadProblem) return;
        if (tab === "pick" && compatibleKeys.length > 0) {
          void applyExisting();
        } else if (compatibleGroups.length > 0) {
          void createAndApply();
        }
      }}
    >
      <DialogHeading
        icon={KeyRound}
        title={t("luchikey.tools.quickSetupTitle", { app: appName })}
        description={t("luchikey.tools.quickSetupSubtitle")}
      />
      <div className="flex min-h-0 flex-auto flex-col gap-3.5 overflow-y-auto px-7 py-3">
        {showAnyLoading ? (
          <p
            role="status"
            aria-live="polite"
            className="m-0 py-4 text-center text-[13px] text-[var(--lk-ink-3)]"
          >
            {t("common.loading")}
          </p>
        ) : showLoadProblem ? (
          <div className="flex flex-col items-start gap-3 rounded-[16px] bg-[var(--lk-notice-bg)] p-4">
            <p className="m-0 text-[13px] leading-5 text-[var(--lk-ink-2)]">
              {relayErrorMessage(t, activeLoadError)}
            </p>
            <PillButton
              variant="outline"
              size="sm"
              icon={RotateCw}
              onClick={onRetry}
            >
              {t("luchikey.home.retry")}
            </PillButton>
          </div>
        ) : (
          <>
            {(compatibleKeys.length > 0 ||
              effectiveKeysLoading ||
              Boolean(effectiveKeysError)) &&
              (compatibleGroups.length > 0 ||
                effectiveGroupsLoading ||
                Boolean(effectiveGroupsError)) && (
                <SegmentedSwitch
                  options={[
                    {
                      value: "pick" as const,
                      label: t("luchikey.tools.quickSetupPickTab"),
                    },
                    {
                      value: "create" as const,
                      label: t("luchikey.tools.quickSetupNewTab"),
                    },
                  ]}
                  value={tab}
                  onChange={(next) => {
                    userSwitchedTabRef.current = true;
                    createdKeyRef.current = null;
                    setRequestId(crypto.randomUUID());
                    setError(null);
                    setTab(next);
                  }}
                  ariaLabel={t("luchikey.tools.quickSetupTitle", {
                    app: appName,
                  })}
                  size="md"
                  fullWidth
                  disabled={submitting}
                />
              )}

            {tab === "pick" && compatibleKeys.length > 0 ? (
              <div className="flex flex-col gap-2">
                <span className={FIELD_LABEL_CLASS}>
                  {t("luchikey.tools.quickSetupPickLabel")}
                </span>
                <div
                  role="radiogroup"
                  aria-label={t("luchikey.tools.quickSetupPickLabel")}
                  onKeyDown={(event) => {
                    if (submitting || compatibleKeys.length === 0) return;
                    const currentIndex = compatibleKeys.findIndex(
                      (k) => k.id === selectedKey?.id,
                    );
                    let nextIndex = -1;
                    if (
                      event.key === "ArrowDown" ||
                      event.key === "ArrowRight"
                    ) {
                      nextIndex =
                        currentIndex >= 0
                          ? (currentIndex + 1) % compatibleKeys.length
                          : 0;
                    } else if (
                      event.key === "ArrowUp" ||
                      event.key === "ArrowLeft"
                    ) {
                      nextIndex =
                        currentIndex >= 0
                          ? (currentIndex - 1 + compatibleKeys.length) %
                            compatibleKeys.length
                          : compatibleKeys.length - 1;
                    } else if (event.key === "Home") {
                      nextIndex = 0;
                    } else if (event.key === "End") {
                      nextIndex = compatibleKeys.length - 1;
                    }
                    if (nextIndex < 0) return;
                    event.preventDefault();
                    setSelectedKeyId(compatibleKeys[nextIndex].id);
                    setError(null);
                    const buttons =
                      event.currentTarget.querySelectorAll<HTMLButtonElement>(
                        '[role="radio"]',
                      );
                    buttons[nextIndex]?.focus();
                  }}
                  className="flex flex-col gap-2"
                >
                  {compatibleKeys.map((key) => {
                    const checked = selectedKey?.id === key.id;
                    const inUse =
                      currentKey !== undefined && key.key === currentKey;
                    const keyCodexImage =
                      appId === "codex"
                        ? codexAllowsImageGeneration(key, groups, codexFallback)
                        : undefined;
                    return (
                      <button
                        key={key.id}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        tabIndex={checked ? 0 : -1}
                        disabled={submitting}
                        onClick={() => {
                          setSelectedKeyId(key.id);
                          setError(null);
                        }}
                        className={cn(
                          "flex w-full items-center gap-3 rounded-[16px] border px-3.5 py-2.5 text-start motion-safe:transition-colors",
                          checked
                            ? "border-[var(--lk-navy)] bg-[var(--lk-fill)]"
                            : "border-[var(--lk-line)] bg-[var(--lk-page)] hover:bg-[var(--lk-fill)]",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border",
                            checked
                              ? "border-[var(--lk-navy)] bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
                              : "border-[color:var(--lk-control-border)] bg-transparent",
                          )}
                        >
                          {checked && <Check className="h-3 w-3" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span
                              title={key.name}
                              className="truncate text-[13.5px] font-bold text-[var(--lk-ink-1)]"
                            >
                              {key.name}
                            </span>
                            {inUse && (
                              <StatusPill tone="cyan" size="sm">
                                {t("luchikey.tools.quickSetupInUse")}
                              </StatusPill>
                            )}
                            {keyCodexImage === true && (
                              <StatusPill tone="ok" size="sm">
                                {t("luchikey.tools.codexImageBadge")}
                              </StatusPill>
                            )}
                            {keyCodexImage === false && (
                              <StatusPill tone="off" size="sm">
                                {t("luchikey.tools.codexImageTextOnlyBadge")}
                              </StatusPill>
                            )}
                          </span>
                          <span
                            title={`${maskKey(key.key)} · ${keyGroupText(t, key, groups, groupRates)}`}
                            className="mt-0.5 block truncate text-[12px] text-[var(--lk-ink-3)]"
                          >
                            <span className="lk-num font-mono">
                              {maskKey(key.key)}
                            </span>
                            {" · "}
                            {keyGroupText(t, key, groups, groupRates)}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : compatibleGroups.length > 0 ? (
              <div className="flex flex-col gap-3.5">
                {compatibleKeys.length === 0 && (
                  <p className="m-0 rounded-[14px] bg-[var(--lk-notice-bg)] px-3.5 py-2.5 text-[12.5px] leading-5 text-[var(--lk-ink-2)]">
                    {t("luchikey.tools.quickSetupNoCompatibleKeys", {
                      app: appName,
                    })}
                  </p>
                )}
                <div className="flex flex-col gap-1.5">
                  <Label className={FIELD_LABEL_CLASS}>
                    {t("luchikey.tools.quickSetupGroupLabel")}
                  </Label>
                  <GroupSelector
                    groups={compatibleGroups}
                    value={selectedGroupId}
                    groupRates={groupRates}
                    disabled={submitting}
                    listMaxHeightClass="max-h-[min(190px,26vh)]"
                    onChange={(value) => {
                      if (submitting) return;
                      setSelectedGroupId(value);
                      setRequestId(crypto.randomUUID());
                      createdKeyRef.current = null;
                      setError(null);
                    }}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={nameId} className={FIELD_LABEL_CLASS}>
                    {t("luchikey.tools.quickSetupNameLabel")}
                  </Label>
                  <Input
                    id={nameId}
                    maxLength={MAX_KEY_NAME_LENGTH}
                    className={FIELD_CLASS}
                    disabled={submitting}
                    placeholder={t("luchikey.tools.quickSetupNamePlaceholder", {
                      app: appName,
                    })}
                    value={keyName}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        (event.nativeEvent.isComposing || event.keyCode === 229)
                      ) {
                        event.preventDefault();
                      }
                    }}
                    onChange={(event) => {
                      setKeyName(event.target.value);
                      setRequestId(crypto.randomUUID());
                      createdKeyRef.current = null;
                    }}
                  />
                </div>
              </div>
            ) : (
              <p className="m-0 rounded-[14px] bg-[var(--lk-notice-bg)] px-4 py-3 text-[13px] leading-5 text-[var(--lk-ink-2)]">
                {t("luchikey.tools.quickSetupNoCompatibleGroups", {
                  app: appName,
                })}
              </p>
            )}
          </>
        )}

        {error && <FormErrorAlert>{error}</FormErrorAlert>}
      </div>

      <DialogActions>
        <PillButton
          variant="link"
          disabled={submitting}
          onClick={openManageKeys}
          className="me-auto px-2"
        >
          {t("luchikey.tools.quickSetupManageKeys")}
        </PillButton>
        <PillButton
          variant="muted"
          disabled={submitting}
          onClick={() => onOpenChange(false)}
        >
          {t("luchikey.keys.cancel")}
        </PillButton>
        {!showAnyLoading &&
          !showLoadProblem &&
          (tab === "pick" && compatibleKeys.length > 0 ? (
            <PillButton
              type="submit"
              icon={Check}
              loading={submitting}
              disabled={!selectedKey}
            >
              {submitting
                ? t("luchikey.tools.quickSetupApplying")
                : t("luchikey.tools.quickSetupApply")}
            </PillButton>
          ) : compatibleGroups.length > 0 ? (
            <PillButton type="submit" icon={Plus} loading={submitting}>
              {submitting
                ? t("luchikey.tools.quickSetupCreating")
                : t("luchikey.tools.quickSetupCreateAndApply", {
                    app: appName,
                  })}
            </PillButton>
          ) : null)}
      </DialogActions>
    </form>
  );
}
