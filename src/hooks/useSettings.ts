import { useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import { useQueryClient } from "@tanstack/react-query";
import { providersApi, settingsApi } from "@/lib/api";
import { reportFrontendError } from "@/lib/frontendLogger";
import { syncCurrentProvidersLiveSafe } from "@/utils/postChangeSync";
import {
  invalidatePiDirectoryCaches,
  useSettingsQuery,
  useSaveSettingsMutation,
} from "@/lib/query";
import { CLAUDE_DESKTOP_STATUS_QUERY_KEY } from "@/lib/query/queries";
import { pluginKeys } from "@/hooks/usePlugins";
import { qoderKeys } from "@/lib/api/qoder";
import { promptKeys } from "@/lib/query/prompts";
import type { Settings } from "@/types";
import {
  ALL_DIRECTORY_FIELDS,
  DIRECTORY_APPS,
  directoryFieldForApp,
  type DirectoryAppId,
  type DirectoryField,
  sanitizeDir,
  sanitizeDirectoryFields,
} from "@/config/directoryApps";
import { workbuddyEdition } from "@/config/workbuddy";
import { useSettingsForm, type SettingsFormState } from "./useSettingsForm";
import {
  useDirectorySettings,
  type ResolvedDirectories,
} from "./useDirectorySettings";
import { useSettingsMetadata } from "./useSettingsMetadata";

interface SaveResult {
  requiresRestart: boolean;
}

export interface UseSettingsResult {
  settings: SettingsFormState | null;
  isLoading: boolean;
  isSaving: boolean;
  isPortable: boolean;
  appConfigDir?: string;
  /** 已保存的 CC Switch 数据目录（没覆盖时为空），用来判断有没有改动没保存 */
  initialAppConfigDir?: string;
  resolvedDirs: ResolvedDirectories;
  requiresRestart: boolean;
  updateSettings: (updates: Partial<SettingsFormState>) => void;
  updateDirectory: (app: DirectoryAppId, value?: string) => void;
  updateAppConfigDir: (value?: string) => void;
  browseDirectory: (app: DirectoryAppId) => Promise<void>;
  browseAppConfigDir: () => Promise<void>;
  resetDirectory: (app: DirectoryAppId) => Promise<void>;
  resetAppConfigDir: () => Promise<void>;
  saveSettings: (
    overrides?: Partial<SettingsFormState>,
    options?: { silent?: boolean },
  ) => Promise<SaveResult | null>;
  autoSaveSettings: (
    updates: Partial<SettingsFormState>,
  ) => Promise<SaveResult | null>;
  resetSettings: () => void;
  acknowledgeRestart: () => void;
}

export type { SettingsFormState, ResolvedDirectories };

export interface UseSettingsOptions {
  loadDirectories?: boolean;
  loadMetadata?: boolean;
}

/**
 * useSettings - 组合层
 * 负责：
 * - 组合 useSettingsForm、useDirectorySettings、useSettingsMetadata
 * - 保存设置逻辑
 * - 重置设置逻辑
 */
export function useSettings(options?: UseSettingsOptions): UseSettingsResult {
  const { t, i18n } = useTranslation();
  const { data } = useSettingsQuery();
  const saveMutation = useSaveSettingsMutation();
  const queryClient = useQueryClient();
  const loadDirectories = options?.loadDirectories ?? true;
  const loadMetadata = options?.loadMetadata ?? true;

  // 1️⃣ 表单状态管理
  const {
    settings,
    isLoading: isFormLoading,
    initialLanguage,
    updateSettings,
    resetSettings: resetForm,
    syncLanguage,
  } = useSettingsForm();

  const latestSettingsRef = useRef(settings);
  latestSettingsRef.current = settings;
  const latestPersistedRef = useRef<Settings | undefined>(undefined);

  // 2️⃣ 目录管理
  const {
    appConfigDir,
    appConfigDirRef,
    resolvedDirs,
    isLoading: isDirectoryLoading,
    initialAppConfigDir,
    initialAppConfigDirRef,
    commitAppConfigDir,
    updateDirectory,
    updateAppConfigDir,
    browseDirectory,
    browseAppConfigDir,
    resetDirectory,
    resetAppConfigDir,
    resetAllDirectories,
  } = useDirectorySettings({
    settings,
    onUpdateSettings: updateSettings,
    enabled: loadDirectories,
  });
  const appConfigDirFallbackRef = useRef(appConfigDir);
  appConfigDirFallbackRef.current = appConfigDir;
  const initialAppConfigDirFallbackRef = useRef(initialAppConfigDir);
  initialAppConfigDirFallbackRef.current = initialAppConfigDir;

  // 3️⃣ 元数据管理
  const {
    isPortable,
    requiresRestart,
    isLoading: isMetadataLoading,
    acknowledgeRestart,
    setRequiresRestart,
  } = useSettingsMetadata({ enabled: loadMetadata });

  // 队列从最近确认持久化的快照累加更新，副作用也基于最新持久化状态比较。
  // 表单状态可能包含乐观更新，不能让未确认的值进入后续全量保存。
  const lastDataPropRef = useRef(data);
  const inFlightSavesRef = useRef(0);
  const autoSaveQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  if (data !== lastDataPropRef.current) {
    lastDataPropRef.current = data;
    if (inFlightSavesRef.current === 0) {
      latestPersistedRef.current = undefined;
    }
  }

  // 重置设置
  const resetSettings = useCallback(() => {
    latestPersistedRef.current = undefined;
    resetForm(data ?? null);
    syncLanguage(initialLanguage);
    resetAllDirectories(
      Object.fromEntries(
        DIRECTORY_APPS.map(({ app }) => [
          app,
          sanitizeDir(data?.[directoryFieldForApp(app, data, i18n?.language)]),
        ]),
      ),
    );
    setRequiresRestart(false);
  }, [
    data,
    i18n?.language,
    initialLanguage,
    resetForm,
    syncLanguage,
    resetAllDirectories,
    setRequiresRestart,
  ]);

  // 同步 Claude 插件集成配置到 ~/.claude/config.json
  // 返回 true 表示已执行过 syncCurrentProvidersLiveSafe，调用方可跳过重复同步
  // prevEnabled 必须由调用方在 saveMutation 之前从实时缓存（queryClient.getQueryData）捕获，
  // 避免 useCallback closure 中 data 因未 re-render 而滞后导致的快速连切 race。
  const syncClaudePluginIfChanged = useCallback(
    async (
      enabled: boolean | undefined,
      prevEnabled: boolean | undefined,
    ): Promise<boolean> => {
      if (enabled === undefined || enabled === prevEnabled) return false;
      try {
        if (enabled) {
          const currentId = await providersApi.getCurrent("claude");
          let isOfficial = false;
          if (currentId) {
            const allProviders = await providersApi.getAll("claude");
            isOfficial = allProviders[currentId]?.category === "official";
          }
          await settingsApi.applyClaudePluginConfig({ official: isOfficial });
        } else {
          await settingsApi.applyClaudePluginConfig({ official: true });
        }

        const syncResult = await syncCurrentProvidersLiveSafe();
        if (!syncResult.ok) {
          reportFrontendError(
            "[useSettings] Failed to sync providers after toggling Claude plugin",
            syncResult.error,
          );
          toast.error(
            t("notifications.syncClaudePluginFailed", {
              defaultValue: "同步 Claude 插件失败",
            }),
          );
        }
        return true;
      } catch (error) {
        reportFrontendError(
          "[useSettings] Failed to sync Claude plugin config",
          error,
        );
        toast.error(
          t("notifications.syncClaudePluginFailed", {
            defaultValue: "同步 Claude 插件失败",
          }),
        );
        return false;
      }
    },
    [t],
  );

  // 系统副作用（开机自启 / Claude 初次引导跳过）失败时同步回滚本地状态、配置文件与查询缓存
  const rollbackSettingsFields = useCallback(
    async (
      payload: Settings,
      revertedFields: Partial<SettingsFormState>,
    ): Promise<Settings> => {
      updateSettings(revertedFields);
      const reverted: Settings = { ...payload, ...revertedFields };
      try {
        await saveMutation.mutateAsync(reverted);
        latestPersistedRef.current = reverted;
        queryClient.setQueryData?.(["settings"], reverted);
      } catch (rollbackError) {
        reportFrontendError(
          "[useSettings] Failed to rollback settings after side-effect failure",
          rollbackError,
        );
      }
      return reverted;
    },
    [queryClient, saveMutation, updateSettings],
  );

  const syncAutoLaunchOrRollback = useCallback(
    async (
      payload: Settings,
      prevLaunch?: boolean,
      prevSilent?: boolean,
    ): Promise<Settings> => {
      if (
        payload.launchOnStartup === undefined ||
        payload.launchOnStartup === prevLaunch
      ) {
        return payload;
      }
      try {
        await settingsApi.setAutoLaunch(payload.launchOnStartup);
        return payload;
      } catch (error) {
        reportFrontendError("Failed to update auto-launch", error);
        toast.error(
          t("settings.autoLaunchFailed", {
            defaultValue: "设置开机自启失败",
          }),
        );
        return rollbackSettingsFields(payload, {
          launchOnStartup: prevLaunch ?? false,
          silentStartup:
            payload.launchOnStartup === false
              ? (prevSilent ?? false)
              : payload.silentStartup,
        });
      }
    },
    [rollbackSettingsFields, t],
  );

  const syncOnboardingSkipOrRollback = useCallback(
    async (
      payload: Settings,
      prevSkip: boolean,
      nextSkip: boolean,
    ): Promise<Settings> => {
      if (nextSkip === prevSkip) return payload;
      try {
        if (nextSkip) {
          await settingsApi.applyClaudeOnboardingSkip();
        } else {
          await settingsApi.clearClaudeOnboardingSkip();
        }
        return payload;
      } catch (error) {
        reportFrontendError(
          "[useSettings] Failed to sync Claude onboarding skip",
          error,
        );
        toast.error(
          nextSkip
            ? t("notifications.skipClaudeOnboardingFailed", {
                defaultValue: "跳过 Claude Code 初次安装确认失败",
              })
            : t("notifications.clearClaudeOnboardingSkipFailed", {
                defaultValue: "恢复 Claude Code 初次安装确认失败",
              }),
        );
        return rollbackSettingsFields(payload, {
          skipClaudeOnboarding: prevSkip,
        });
      }
    },
    [rollbackSettingsFields, t],
  );

  const invalidateWorkBuddyEditionCaches = useCallback(
    async (previous: Settings | undefined, next: Settings) => {
      if (
        workbuddyEdition(next, i18n.language) ===
        workbuddyEdition(previous, i18n.language)
      ) {
        return;
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["providers", "workbuddy"] }),
        queryClient.invalidateQueries({
          queryKey: ["workbuddy", "modelOwners"],
        }),
        queryClient.invalidateQueries({
          queryKey: ["config-status", "workbuddy"],
        }),
        queryClient.invalidateQueries({
          queryKey: ["managed-auth-status", "workbuddy_account"],
        }),
        queryClient.invalidateQueries({ queryKey: ["workbuddy-account-live"] }),
        queryClient.invalidateQueries({
          queryKey: ["workbuddy-account-quota"],
        }),
        queryClient.invalidateQueries({ queryKey: promptKeys.all }),
        queryClient.invalidateQueries({ queryKey: ["skills", "installed"] }),
      ]);
    },
    [i18n.language, queryClient],
  );

  // 即时保存设置（用于 General 标签页的实时更新）
  // 串行队列 + 基于最新持久化快照合并/对比系统状态，避免快速连点导致陈旧闭包覆盖、
  // 失败的乐观更新泄漏进后续保存，或跳过系统副作用同步；
  // 通用保存错误 toast 由上层调用方负责单层展示（系统副作用回滚仍由此处提示）。
  const runAutoSave = useCallback(
    async (updates: Partial<SettingsFormState>): Promise<SaveResult | null> => {
      const persisted =
        latestPersistedRef.current ??
        queryClient.getQueryData<Settings>(["settings"]) ??
        data;
      const base = persisted
        ? {
            ...persisted,
            language: persisted.language ?? latestSettingsRef.current?.language,
          }
        : latestSettingsRef.current;
      const mergedSettings = base ? { ...base, ...updates } : null;
      if (!mergedSettings) return null;

      // 目录草稿只由显式「保存」写入，自动保存沿用已确认的值
      for (const field of ALL_DIRECTORY_FIELDS) {
        if (!(field in updates)) mergedSettings[field] = persisted?.[field];
      }

      try {
        const {
          webdavSync: _ignoredWebdavSync,
          s3Sync: _ignoredS3Sync,
          ...restSettings
        } = mergedSettings;

        const payload: Settings = {
          ...restSettings,
          ...sanitizeDirectoryFields(mergedSettings),
          language: mergedSettings.language,
        };

        const prevPluginEnabled = persisted?.enableClaudePluginIntegration;
        const prevLaunch = persisted?.launchOnStartup;
        const prevSilent = persisted?.silentStartup;
        const prevSkipOnboarding = persisted?.skipClaudeOnboarding ?? false;

        // 保存到配置文件
        await saveMutation.mutateAsync(payload);
        latestPersistedRef.current = payload;
        const resolvedLanguage =
          payload.language ?? latestSettingsRef.current?.language;
        if (latestSettingsRef.current) {
          latestSettingsRef.current = {
            ...latestSettingsRef.current,
            ...updates,
            ...(resolvedLanguage ? { language: resolvedLanguage } : {}),
          };
        } else if (resolvedLanguage) {
          latestSettingsRef.current = {
            ...payload,
            language: resolvedLanguage,
          };
        }
        await invalidateWorkBuddyEditionCaches(persisted, payload);
        queryClient.setQueryData?.(["settings"], payload);

        let latestPayload = await syncAutoLaunchOrRollback(
          payload,
          prevLaunch,
          prevSilent,
        );

        // Claude Code 初次安装确认：开=写入 hasCompletedOnboarding=true；关=删除该字段
        // 仅在本次更新包含 skipClaudeOnboarding 时触发，避免其它自动保存误触发
        const nextSkipClaudeOnboarding = updates.skipClaudeOnboarding;
        if (nextSkipClaudeOnboarding !== undefined) {
          latestPayload = await syncOnboardingSkipOrRollback(
            latestPayload,
            prevSkipOnboarding,
            nextSkipClaudeOnboarding,
          );
        }

        await syncClaudePluginIfChanged(
          latestPayload.enableClaudePluginIntegration,
          prevPluginEnabled,
        );

        // 持久化语言偏好
        try {
          if (typeof window !== "undefined" && updates.language) {
            window.localStorage.setItem("language", updates.language);
          }
        } catch (error) {
          reportFrontendError(
            "[useSettings] Failed to persist language preference",
            error,
          );
        }

        // 更新托盘菜单
        try {
          await providersApi.updateTrayMenu();
        } catch (error) {
          reportFrontendError(
            "[useSettings] Failed to refresh tray menu",
            error,
          );
        }

        return { requiresRestart: false };
      } catch (error) {
        reportFrontendError(
          "[useSettings] Failed to auto-save settings",
          error,
        );
        throw error;
      }
    },
    [
      invalidateWorkBuddyEditionCaches,
      data,
      queryClient,
      saveMutation,
      syncAutoLaunchOrRollback,
      syncClaudePluginIfChanged,
      syncOnboardingSkipOrRollback,
    ],
  );

  const enqueueSave = useCallback(<T>(task: () => Promise<T>): Promise<T> => {
    inFlightSavesRef.current += 1;
    const run = async (): Promise<T> => {
      try {
        return await task();
      } finally {
        inFlightSavesRef.current -= 1;
      }
    };
    const next = autoSaveQueueRef.current.then(run, run);
    autoSaveQueueRef.current = next.catch(() => undefined);
    return next;
  }, []);

  const autoSaveSettings = useCallback(
    (updates: Partial<SettingsFormState>): Promise<SaveResult | null> =>
      enqueueSave(() => runAutoSave(updates)),
    [enqueueSave, runAutoSave],
  );

  // 完整保存设置（用于 Advanced 标签页的手动保存）
  // 与 autoSaveSettings 共用同一串行队列，避免与刚完成的自动保存交错并读到陈旧闭包 `data`。
  const runFullSave = useCallback(
    async (
      overrides?: Partial<SettingsFormState>,
      options?: { silent?: boolean },
    ): Promise<SaveResult | null> => {
      const currentForm = latestSettingsRef.current;
      if (!currentForm) return null;
      try {
        // 在 mutate 之前从实时持久快照与缓存捕获上一次持久化设置，
        // 避免 closure 里的 `data` 因 React 尚未 re-render 而滞后
        const prevSettings =
          latestPersistedRef.current ??
          queryClient.getQueryData<Settings>(["settings"]) ??
          data;
        const mergedSettings = {
          ...(prevSettings ?? {}),
          ...currentForm,
          ...overrides,
        };
        const sanitizedAppDir = sanitizeDir(
          appConfigDirRef
            ? appConfigDirRef.current
            : appConfigDirFallbackRef.current,
        );
        const previousAppDir = initialAppConfigDirRef
          ? initialAppConfigDirRef.current
          : initialAppConfigDirFallbackRef.current;
        const {
          webdavSync: _ignoredWebdavSync,
          s3Sync: _ignoredS3Sync,
          ...restSettings
        } = mergedSettings;

        const payload: Settings = {
          ...restSettings,
          ...sanitizeDirectoryFields(mergedSettings),
          language: mergedSettings.language,
        };

        const prevPluginEnabled = prevSettings?.enableClaudePluginIntegration;

        await saveMutation.mutateAsync(payload);
        latestPersistedRef.current = payload;
        const resolvedLanguage = payload.language ?? currentForm.language;
        latestSettingsRef.current = {
          ...currentForm,
          ...payload,
          ...(resolvedLanguage ? { language: resolvedLanguage } : {}),
        };
        queryClient.setQueryData?.(["settings"], payload);
        await invalidateWorkBuddyEditionCaches(prevSettings, payload);

        await settingsApi.setAppConfigDirOverride(sanitizedAppDir ?? null);
        // 基准值换成刚存的：设置页不卸载，下次比较和「需要重启」都只跟真正没保存的改动走
        commitAppConfigDir(sanitizedAppDir);

        let latestPayload = await syncAutoLaunchOrRollback(
          payload,
          prevSettings?.launchOnStartup,
          prevSettings?.silentStartup,
        );

        // Claude Code 初次安装确认：开=写入 hasCompletedOnboarding=true；关=删除该字段
        latestPayload = await syncOnboardingSkipOrRollback(
          latestPayload,
          prevSettings?.skipClaudeOnboarding ?? false,
          payload.skipClaudeOnboarding ?? false,
        );

        const pluginSynced = await syncClaudePluginIfChanged(
          latestPayload.enableClaudePluginIntegration,
          prevPluginEnabled,
        );

        try {
          if (typeof window !== "undefined" && payload.language) {
            window.localStorage.setItem("language", payload.language);
          }
        } catch (error) {
          reportFrontendError(
            "[useSettings] Failed to persist language preference",
            error,
          );
        }

        try {
          await providersApi.updateTrayMenu();
        } catch (error) {
          reportFrontendError(
            "[useSettings] Failed to refresh tray menu",
            error,
          );
        }

        // 任一 app 的目录覆盖发生变化后，立即把当前状态投影到新的 live 目录。
        // 如果插件同步已经执行过 syncCurrentProvidersLiveSafe，则跳过避免重复
        const previousDirs = sanitizeDirectoryFields(prevSettings);
        const dirChanged = (field: DirectoryField) =>
          payload[field] !== previousDirs[field];
        if (
          !pluginSynced &&
          DIRECTORY_APPS.some(
            ({ field, syncsLive }) => syncsLive && dirChanged(field),
          )
        ) {
          const syncResult = await syncCurrentProvidersLiveSafe();
          if (!syncResult.ok) {
            reportFrontendError(
              "[useSettings] Failed to sync current providers after directory change",
              syncResult.error,
            );
          }
        }
        if (dirChanged("piConfigDir")) {
          await invalidatePiDirectoryCaches(queryClient);
        }
        if (dirChanged("ompConfigDir")) {
          await invalidatePiDirectoryCaches(queryClient, "omp");
        }
        if (dirChanged("dshConfigDir")) {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["providers", "dsh"] }),
            queryClient.invalidateQueries({
              queryKey: ["skills", "installed"],
            }),
            queryClient.invalidateQueries({ queryKey: ["sessions"] }),
            // DSH_ACCOUNT_STATUS_KEY：登录凭据也在 DSH 主目录里，不刷新会显示旧目录的账号
            queryClient.invalidateQueries({
              queryKey: ["dsh-account-status"],
            }),
          ]);
        }
        const invalidations: Promise<void>[] = [];
        const invalidate = (queryKey: readonly unknown[]) => {
          invalidations.push(queryClient.invalidateQueries({ queryKey }));
        };
        let invalidateSkillsAndSessions = false;
        if (dirChanged("claudeDesktopConfigDir")) {
          invalidate(["providers", "claude-desktop"]);
          invalidate(CLAUDE_DESKTOP_STATUS_QUERY_KEY);
        }
        if (dirChanged("mcodeConfigDir")) {
          invalidate(["providers", "mcode"]);
          invalidate(pluginKeys.installed("mcode"));
          invalidateSkillsAndSessions = true;
        }
        if (dirChanged("kimiConfigDir")) {
          invalidate(["providers", "kimi"]);
          invalidateSkillsAndSessions = true;
        }
        if (dirChanged("agyConfigDir")) {
          invalidate(["providers", "agy"]);
          invalidate(pluginKeys.installed("agy"));
          invalidate(["agy-desktop-status"]);
          invalidateSkillsAndSessions = true;
        }
        if (dirChanged("grokConfigDir")) {
          invalidate(["grokbuild-desktop-status"]);
        }
        if (dirChanged("copilotConfigDir")) {
          invalidate(["providers", "copilot"]);
          invalidate(["copilot", "cli-signed-in-account"]);
          invalidateSkillsAndSessions = true;
        }
        if (
          dirChanged("workbuddyConfigDir") ||
          dirChanged("workbuddyAiConfigDir")
        ) {
          invalidate(["providers", "workbuddy"]);
          invalidate(["workbuddy", "modelOwners"]);
          invalidate(["config-status", "workbuddy"]);
          invalidate(["managed-auth-status", "workbuddy_account"]);
          invalidate(["workbuddy-account-live"]);
          invalidate(["workbuddy-account-quota"]);
          invalidate(promptKeys.all);
          invalidateSkillsAndSessions = true;
        }
        if (dirChanged("codebuddyConfigDir")) {
          invalidate(["providers", "codebuddy"]);
          invalidateSkillsAndSessions = true;
        }
        if (dirChanged("qoderConfigDir") || dirChanged("qoderCnConfigDir")) {
          invalidate(["providers", "qoder"]);
          invalidate(qoderKeys.all);
          invalidateSkillsAndSessions = true;
        }
        if (dirChanged("stepcodeConfigDir")) {
          invalidations.push(
            invalidatePiDirectoryCaches(queryClient, "stepcode"),
          );
          invalidate(["managed-auth-status", "stepcode_oauth"]);
          invalidate(["stepcodeAccountLive"]);
          invalidate(["config-status", "stepcode"]);
          invalidate(promptKeys.all);
        }
        if (invalidateSkillsAndSessions) {
          invalidate(["skills", "installed"]);
          invalidate(["sessions"]);
        }
        if (invalidations.length > 0) {
          await Promise.all(invalidations);
        }

        const appDirChanged = sanitizedAppDir !== (previousAppDir ?? undefined);
        setRequiresRestart(appDirChanged);

        if (!options?.silent) {
          toast.success(
            t("notifications.settingsSaved", {
              defaultValue: "设置已保存",
            }),
            { closeButton: true },
          );
        }

        return { requiresRestart: appDirChanged };
      } catch (error) {
        reportFrontendError("[useSettings] Failed to save settings", error);
        toast.error(
          t("notifications.settingsSaveFailed", {
            defaultValue: "保存设置失败: {{error}}",
            error: (error as Error)?.message ?? String(error),
          }),
        );
        throw error;
      }
    },
    [
      appConfigDirRef,
      commitAppConfigDir,
      data,
      initialAppConfigDirRef,
      invalidateWorkBuddyEditionCaches,
      queryClient,
      saveMutation,
      setRequiresRestart,
      syncAutoLaunchOrRollback,
      syncClaudePluginIfChanged,
      syncOnboardingSkipOrRollback,
      t,
    ],
  );

  const saveSettings = useCallback(
    (
      overrides?: Partial<SettingsFormState>,
      options?: { silent?: boolean },
    ): Promise<SaveResult | null> =>
      enqueueSave(() => runFullSave(overrides, options)),
    [enqueueSave, runFullSave],
  );

  const isLoading = useMemo(
    () => isFormLoading || isDirectoryLoading || isMetadataLoading,
    [isFormLoading, isDirectoryLoading, isMetadataLoading],
  );

  return {
    settings,
    isLoading,
    isSaving: saveMutation.isPending,
    isPortable,
    appConfigDir,
    initialAppConfigDir,
    resolvedDirs,
    requiresRestart,
    updateSettings,
    updateDirectory,
    updateAppConfigDir,
    browseDirectory,
    browseAppConfigDir,
    resetDirectory,
    resetAppConfigDir,
    saveSettings,
    autoSaveSettings,
    resetSettings,
    acknowledgeRestart,
  };
}
